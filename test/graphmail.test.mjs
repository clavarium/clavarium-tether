import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphMail } from '../host/connectors/graphmail.mjs';

const target = { title: 'Mail — a@example.com (Microsoft)', config: { provider: 'microsoft', user: 'a@example.com' } };
const ctx = { secret: async () => 'refresh-token' };

/* A fake Graph: records requests, answers from a script keyed by "METHOD path"
   (query string dropped). A route value is the JSON the call returns; `_status`
   overrides the status for acts that return no content. */
function fakeGraph(routes) {
    const calls = [];
    const fetch = async (url, opts) => {
        const path = url.replace('https://graph.microsoft.com/v1.0', '');
        calls.push({ method: opts.method, path, auth: opts.headers.authorization, body: opts.body ? JSON.parse(opts.body) : undefined });
        const hit = routes[`${opts.method} ${path.split('?')[0]}`];
        if (hit === undefined) return { ok: false, status: 404, json: async () => ({ error: { message: 'not found' } }) };
        const status = hit._status ?? 200;
        const empty = hit._status === 202 || hit._status === 204;  /* these answer with no body */
        return { ok: status < 400, status, json: async () => hit, text: async () => (empty ? '' : JSON.stringify(hit)) };
    };
    return { fetch, calls };
}
const mint = async () => 'ACCESS';

test('list reads the inbox, newest first, with a Bearer token (never a password)', async () => {
    const { fetch, calls } = fakeGraph({ 'GET /me/mailFolders/inbox/messages': { value: [
        { id: 'AAA', receivedDateTime: '2026-10-27T10:00:00Z', from: { emailAddress: { address: 'x@example.com' } }, subject: 'Hi' },
    ] } });
    const g = graphMail({ fetch, token: mint });
    const r = await g.list(target, {}, ctx);
    assert.match(r.text, /#AAA/); assert.match(r.text, /From: x@example\.com/); assert.match(r.text, /Subject: Hi/);
    assert.equal(calls[0].auth, 'Bearer ACCESS');
    assert.match(calls[0].path, /\$orderby=receivedDateTime/);
});

test('list filters by a since/before window on the property it orders by', async () => {
    const { fetch, calls } = fakeGraph({ 'GET /me/mailFolders/inbox/messages': { value: [] } });
    const g = graphMail({ fetch, token: mint });
    const r = await g.list(target, { since: '2026-01-01', before: '2026-02-01' }, ctx);
    const path = decodeURIComponent(calls[0].path);
    assert.match(path, /\$filter=receivedDateTime ge 2026-01-01T00:00:00\.000Z and receivedDateTime lt 2026-02-01T00:00:00\.000Z/);
    assert.match(path, /\$orderby=receivedDateTime/);
    assert.match(r.text, /in that range/);
});

test('read returns decoded body (html stripped) and lists attachments by name, never bytes', async () => {
    const { fetch } = fakeGraph({
        'GET /me/messages/AAA': { id: 'AAA', receivedDateTime: '2026-10-27T10:00:00Z', from: { emailAddress: { address: 'x@example.com' } }, toRecipients: [{ emailAddress: { address: 'me@example.com' } }], subject: 'Hi', hasAttachments: true, body: { contentType: 'html', content: '<p>Bonjour<br>monde</p><script>bad()</script>' } },
        'GET /me/messages/AAA/attachments': { value: [{ name: 'photo.png', contentType: 'image/png', size: 2048 }] },
    });
    const g = graphMail({ fetch, token: mint });
    const r = await g.read(target, { uid: 'AAA' }, ctx);
    assert.match(r.text, /From: x@example\.com/); assert.match(r.text, /Bonjour\nmonde/); assert.doesNotMatch(r.text, /<p>|script|bad\(\)/);
    assert.match(r.text, /photo\.png \(image\/png, 2 KB\)/);
});

test('read surfaces a meeting invitation date for an event message', async () => {
    const { fetch } = fakeGraph({
        'GET /me/messages/INV': { id: 'INV', from: { emailAddress: { address: 'org@example.com' } }, subject: 'PG X Emilie', body: { contentType: 'text', content: 'Join on Teams' }, hasAttachments: false },
        'GET /me/messages/INV/microsoft.graph.eventMessage/event': { subject: 'PG X Emilie', start: { dateTime: '2026-11-10T16:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-11-10T17:00:00', timeZone: 'UTC' }, location: { displayName: 'Microsoft Teams' } },
    });
    const g = graphMail({ fetch, token: mint });
    const r = await g.read(target, { uid: 'INV' }, ctx);
    assert.match(r.text, /--- Invitation ---/);
    assert.match(r.text, /2026-11-10 16:00/, 'the event date, not just the body');
    assert.match(r.text, /Microsoft Teams/);
});

test('a plain message has no invitation section (the event cast fails and is ignored)', async () => {
    const { fetch } = fakeGraph({ 'GET /me/messages/N': { id: 'N', from: { emailAddress: { address: 'a@example.com' } }, subject: 'Hi', body: { contentType: 'text', content: 'hello there' }, hasAttachments: false } });
    const g = graphMail({ fetch, token: mint });
    const r = await g.read(target, { uid: 'N' }, ctx);
    assert.doesNotMatch(r.text, /Invitation/);
    assert.match(r.text, /hello there/);
});

test('send posts a well-formed Graph message from the fields', async () => {
    const { fetch, calls } = fakeGraph({ 'POST /me/messages': { id: 'D1', internetMessageId: '<d1@example.com>' }, 'POST /me/messages/D1/send': { _status: 202 } });
    const g = graphMail({ fetch, token: mint });
    await g.send(target, { to: 'c@example.com, e@example.org', subject: 'Yo', body: 'text' }, ctx);
    const sent = calls[0];
    assert.equal(sent.method, 'POST');
    assert.deepEqual(sent.body.toRecipients.map((r) => r.emailAddress.address), ['c@example.com', 'e@example.org']);
    assert.equal(sent.body.body.contentType, 'html', 'the Markdown body goes as HTML');
    assert.match(sent.body.body.content, /<p>text<\/p>/);
    assert.equal(sent.body.attachments, undefined, 'no attachments key without a file');
});

test('a 202 with an empty body (the send) is a success, not a JSON-parse crash', async () => {
    // Real fetch throws "Unexpected end of JSON input" on .json() of an empty 202.
    const fetch = async (url) => (url.endsWith('/send') ? { ok: true, status: 202, text: async () => '', json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } }
        : { ok: true, status: 201, text: async () => JSON.stringify({ id: 'D1', internetMessageId: '<d1@example.com>' }), json: async () => ({ id: 'D1', internetMessageId: '<d1@example.com>' }) });
    const g = graphMail({ fetch, token: mint });
    const r = await g.send(target, { to: 'x@example.com', subject: 'S', body: 'b' }, ctx);
    assert.match(r.text, /[Ss]ent/, 'the send reports success, the empty body does not crash it');
});

test('send joins a file as a Graph fileAttachment when given one', async () => {
    const { fetch, calls } = fakeGraph({ 'POST /me/messages': { id: 'D1', internetMessageId: '<d1@example.com>' }, 'POST /me/messages/D1/send': { _status: 202 } });
    const g = graphMail({ fetch, token: mint });
    await g.send(target, { to: 'c@example.com', subject: 'Yo', body: 'text', attach: 'SGVsbG8=', attachName: 'note.txt' }, ctx);
    const att = calls[0].body.attachments;
    assert.equal(att.length, 1);
    assert.equal(att[0]['@odata.type'], '#microsoft.graph.fileAttachment');
    assert.equal(att[0].name, 'note.txt');
    assert.equal(att[0].contentBytes, 'SGVsbG8=', 'the base64 is passed straight through (what Graph wants)');
});

test('send joins SEVERAL files (attachments array), none dropped', async () => {
    const { fetch, calls } = fakeGraph({ 'POST /me/messages': { id: 'D1', internetMessageId: '<d1@example.com>' }, 'POST /me/messages/D1/send': { _status: 202 } });
    const g = graphMail({ fetch, token: mint });
    const r = await g.send(target, { to: 'c@example.com', subject: 'Yo', body: 't', attachments: [{ name: 'a.html', bytes: 'QUJD' }, { name: 'b.html', bytes: 'REVG' }] }, ctx);
    const att = calls[0].body.attachments;
    assert.equal(att.length, 2, 'both files are attached, not just the last');
    assert.deepEqual(att.map((x) => x.name), ['a.html', 'b.html']);
    assert.match(r.text, /a\.html.*b\.html/, 'the result lists both');
});

test('source fetches the raw MIME via $value (not JSON)', async () => {
    const fetch = async (url) => (url.endsWith('/$value')
        ? { ok: true, status: 200, text: async () => 'From: a@example.com\r\nSubject: S\r\n\r\nraw body here' }
        : { ok: false, status: 404, json: async () => ({}) });
    const g = graphMail({ fetch, token: mint });
    const r = await g.source(target, { uid: 'X' }, ctx);
    assert.match(r.text, /Subject: S/);
    assert.match(r.text, /raw body here/);
});

test('attachment lists without contentBytes (the bug), then fetches the chosen file in full for its bytes', async () => {
    const { fetch, calls } = fakeGraph({
        'GET /me/messages/X/attachments': { value: [{ id: 'a1', name: 'r.pdf', contentType: 'application/pdf', size: 9 }] },
        'GET /me/messages/X/attachments/a1': { id: 'a1', name: 'r.pdf', contentType: 'application/pdf', size: 9, contentBytes: Buffer.from('PDF-BYTES').toString('base64') },
    });
    const g = graphMail({ fetch, token: mint });
    const r = await g.attachment(target, { uid: 'X', which: 'r.pdf' }, ctx);
    assert.match(r.text, /r\.pdf \(application\/pdf/);
    assert.equal(Buffer.from(r.text.split('\n\n').pop().trim(), 'base64').toString(), 'PDF-BYTES');
    assert.doesNotMatch(decodeURIComponent(calls[0].path), /contentBytes/, 'the list query no longer asks for contentBytes on the mixed collection');
    assert.ok(calls.some((c) => c.path.includes('/attachments/a1')), 'it fetches the chosen attachment in full');
});

test('attachment refuses a non-file attachment (no contentBytes) with a clear message', async () => {
    const { fetch } = fakeGraph({
        'GET /me/messages/X/attachments': { value: [{ id: 'ref1', name: 'shared.docx', contentType: 'application/vnd...', size: 0 }] },
        'GET /me/messages/X/attachments/ref1': { id: 'ref1', name: 'shared.docx', '@odata.type': '#microsoft.graph.referenceAttachment' },
    });
    const g = graphMail({ fetch, token: mint });
    await assert.rejects(g.attachment(target, { uid: 'X', which: 'shared.docx' }, ctx), /not a downloadable file attachment/);
});

test('move and flag hit the right Graph endpoints (acts)', async () => {
    const { fetch, calls } = fakeGraph({ 'POST /me/messages/AAA/move': { _status: 201 }, 'PATCH /me/messages/AAA': { _status: 200 } });
    const g = graphMail({ fetch, token: mint });
    await g.move(target, { uid: 'AAA', mailbox: 'archive' }, ctx);
    assert.equal(calls[0].body.destinationId, 'archive');
    await g.flag(target, { uid: 'AAA', flag: 'read' }, ctx);
    assert.deepEqual(calls[1].body, { isRead: true });
});

test('remove soft-deletes a message via Graph DELETE', async () => {
    const { fetch, calls } = fakeGraph({ 'DELETE /me/messages/X': { _status: 204 }, 'GET /me/messages/X': { parentFolderId: 'INBOXID' }, 'GET /me/mailFolders/deleteditems': { id: 'BINID' } });
    const g = graphMail({ fetch, token: mint });
    const r = await g.remove(target, { uid: 'X' }, ctx);
    assert.match(r.text, /Deleted X: moved to Deleted Items, where it can be restored/, 'said as over IMAP');
    const del = calls.find((c) => c.method === 'DELETE');
    assert.match(del.path, /\/me\/messages\/X/);
    /* already in Deleted Items: gone for good, and said so */
    const f2 = fakeGraph({ 'DELETE /me/messages/X': { _status: 204 }, 'GET /me/messages/X': { parentFolderId: 'BINID' }, 'GET /me/mailFolders/deleteditems': { id: 'BINID' } });
    assert.match((await graphMail({ fetch: f2.fetch, token: mint }).remove(target, { uid: 'X' }, ctx)).text, /for good: it was already in Deleted Items/);
    /* no such message: refused, nothing deleted */
    const f3 = fakeGraph({ 'DELETE /me/messages/X': { _status: 204 }, 'GET /me/mailFolders/deleteditems': { id: 'BINID' } });
    await assert.rejects(graphMail({ fetch: f3.fetch, token: mint }).remove(target, { uid: 'X' }, ctx), /not found/);
    assert.ok(!f3.calls.some((c) => c.method === 'DELETE'));
});

test('Microsoft: a folder named by a person is found by its display name (move, list); an unknown one is refused with the list', async () => {
    const f = fakeGraph({ 'GET /me/mailFolders': { value: [{ id: 'F-CLIENTS', displayName: 'Clients' }, { id: 'F-INV', displayName: 'Factures' }] },
        'GET /me/mailFolders/F-CLIENTS/childFolders': { value: [{ id: 'F-2026', displayName: '2026' }] }, 'POST /me/messages/M/move': {}, 'GET /me/mailFolders/F-INV/messages': { value: [] } });
    const g = graphMail({ fetch: f.fetch, token: mint });
    await g.move(target, { uid: 'M', mailbox: 'Clients/2026' }, ctx);
    assert.equal(f.calls.find((c) => c.path === '/me/messages/M/move').body.destinationId, 'F-2026');
    await g.move(target, { uid: 'M', mailbox: 'Trash' }, ctx);
    assert.equal(f.calls.filter((c) => c.path === '/me/messages/M/move')[1].body.destinationId, 'deleteditems', 'a well-known name is passed as is');
    await g.list(target, { mailbox: 'factures' }, ctx);
    assert.ok(f.calls.some((c) => c.path.startsWith('/me/mailFolders/F-INV/messages')));
    await assert.rejects(g.move(target, { uid: 'M', mailbox: 'Nope' }, ctx), /no folder "Nope" \(folders: Clients, Factures\)/);
});

test('Microsoft: a reply whose draft cannot be finished leaves no half-made draft, and says nothing was sent', async () => {
    const f = fakeGraph({ 'POST /me/messages/AAA/createReply': { id: 'R9', toRecipients: [{ emailAddress: { address: 'x@example.com' } }], body: { content: '' } }, 'DELETE /me/messages/R9': { _status: 204 } });
    await assert.rejects(graphMail({ fetch: f.fetch, token: mint }).reply(target, { uid: 'AAA', body: 'ok' }, ctx), /nothing was sent$/);
    assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.path === '/me/messages/R9'));
    assert.ok(!f.calls.some((c) => c.path.endsWith('/send')));
});

test('Microsoft: a sent mail carries a mark of its own (X-Tether-Ref) and is handed back to be watched; seen/starred are read/flagged', async () => {
    const f = fakeGraph({ 'POST /me/messages': { id: 'D1', internetMessageId: '<d1@example.com>' }, 'POST /me/messages/D1/send': { _status: 202 }, 'PATCH /me/messages/M': {} });
    const g = graphMail({ fetch: f.fetch, token: mint });
    const r = await g.send(target, { to: 'c@example.com', cc: 'd@example.com', subject: 'Devis', body: 'b' }, ctx);
    const ref = f.calls[0].body.internetMessageHeaders[0];
    assert.equal(ref.name, 'X-Tether-Ref');
    assert.deepEqual(r.watch, { id: ref.value, to: ['c@example.com', 'd@example.com'], subject: 'Devis', from: undefined });
    await g.flag(target, { uid: 'M', flag: 'starred' }, ctx);
    assert.deepEqual(f.calls.at(-1).body, { flag: { flagStatus: 'flagged' } });
});

test('a 401 says to reconnect (scope may be missing)', async () => {
    const fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const g = graphMail({ fetch, token: mint });
    await assert.rejects(() => g.list(target, {}, ctx), /reconnect the account/);
});

test('send with format "text" keeps the body as written; bcc goes as bccRecipients', async () => {
    const { fetch, calls } = fakeGraph({ 'POST /me/messages': { id: 'D1', internetMessageId: '<d1@example.com>' }, 'POST /me/messages/D1/send': { _status: 202 } });
    const g = graphMail({ fetch, token: mint });
    await g.send(target, { to: 'c@example.com', bcc: 'h@example.com', subject: 'Yo', body: '**as is**', format: 'text' }, ctx);
    assert.deepEqual(calls[0].body.body, { contentType: 'text', content: '**as is**' });
    assert.deepEqual(calls[0].body.bccRecipients.map((r) => r.emailAddress.address), ['h@example.com']);
});

test('send with draft keeps it in Drafts, never sends', async () => {
    const { fetch, calls } = fakeGraph({ 'POST /me/messages': { id: 'D1' } });
    const r = await graphMail({ fetch, token: mint }).send(target, { to: 'c@example.com', subject: 'Yo', body: 'b', draft: true }, ctx);
    assert.match(r.text, /Draft saved/);
    assert.ok(!calls.some((c) => /sendMail|\/send$/.test(c.path)), 'nothing sent');
});

test('reply drafts in the thread, puts the answer above the quote, then sends', async () => {
    const { fetch, calls } = fakeGraph({
        'POST /me/messages/AAA/createReply': { id: 'R1', toRecipients: [{ emailAddress: { address: 'x@example.com' } }], body: { contentType: 'html', content: '<html><body><div>original</div></body></html>' } },
        'PATCH /me/messages/R1': {}, 'POST /me/messages/R1/send': { _status: 202 },
    });
    const r = await graphMail({ fetch, token: mint }).reply(target, { uid: 'AAA', body: 'Thanks **a lot**' }, ctx);
    const patch = calls.find((c) => c.method === 'PATCH');
    assert.match(patch.body.body.content, /<body>\s*<p>Thanks <strong>a lot<\/strong><\/p>[\s\S]*<div>original<\/div>/, 'answer first, quote kept');
    assert.ok(calls.some((c) => c.path === '/me/messages/R1/send'));
    assert.match(r.text, /Sent to x@example\.com/);
});

test('reply with all uses createReplyAll and adds a cc', async () => {
    const { fetch, calls } = fakeGraph({
        'POST /me/messages/AAA/createReplyAll': { id: 'R2', toRecipients: [{ emailAddress: { address: 'x@example.com' } }], ccRecipients: [{ emailAddress: { address: 'y@example.com' } }], body: { content: '' } },
        'PATCH /me/messages/R2': {}, 'POST /me/messages/R2/send': { _status: 202 },
    });
    await graphMail({ fetch, token: mint }).reply(target, { uid: 'AAA', body: 'ok', all: true, cc: 'z@example.com' }, ctx);
    const patch = calls.find((c) => c.method === 'PATCH');
    assert.deepEqual(patch.body.ccRecipients.map((r) => r.emailAddress.address), ['y@example.com', 'z@example.com']);
});

const fwdRoutes = (extra = {}) => ({
    'POST /me/messages/AAA/createForward': { id: 'F1', body: { content: '<html><body>orig</body></html>' } },
    'GET /me/messages/F1/attachments': { value: [{ id: 'a1', name: 'plan.pdf' }, { id: 'a2', name: 'photo.png' }] },
    'DELETE /me/messages/F1/attachments/a1': { _status: 204 }, 'DELETE /me/messages/F1/attachments/a2': { _status: 204 },
    'PATCH /me/messages/F1': {}, 'POST /me/messages/F1/send': { _status: 202 }, 'POST /me/messages/F1/attachments': {}, ...extra,
});

test('forward keeps every file of the original by default', async () => {
    const { fetch, calls } = fakeGraph(fwdRoutes());
    const r = await graphMail({ fetch, token: mint }).forward(target, { uid: 'AAA', to: 'c@example.com', body: 'FYI' }, ctx);
    assert.ok(!calls.some((c) => c.method === 'DELETE'), 'no file taken off');
    assert.match(r.text, /with plan\.pdf, photo\.png/);
});

test('forward with keep "none" takes every file off; with a name keeps only it', async () => {
    let f = fakeGraph(fwdRoutes());
    await graphMail({ fetch: f.fetch, token: mint }).forward(target, { uid: 'AAA', to: 'c@example.com', keep: 'none' }, ctx);
    assert.equal(f.calls.filter((c) => c.method === 'DELETE').length, 2);
    f = fakeGraph(fwdRoutes());
    const r = await graphMail({ fetch: f.fetch, token: mint }).forward(target, { uid: 'AAA', to: 'c@example.com', keep: 'plan' }, ctx);
    assert.deepEqual(f.calls.filter((c) => c.method === 'DELETE').map((c) => c.path), ['/me/messages/F1/attachments/a2']);
    assert.match(r.text, /with plan\.pdf[ .]/);
});

test('forward naming a file the original lacks is refused, and the half-made draft removed', async () => {
    const f = fakeGraph(fwdRoutes({ 'DELETE /me/messages/F1': { _status: 204 } }));
    await assert.rejects(graphMail({ fetch: f.fetch, token: mint }).forward(target, { uid: 'AAA', to: 'c@example.com', keep: 'budget' }, ctx), /no attachment "budget"/);
    assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.path === '/me/messages/F1'));
    assert.ok(!f.calls.some((c) => c.path.endsWith('/send')));
});

test('loop 5: a forward whose files cannot be sorted, or a send refused, never leaves a draft unsaid', async () => {
    const f = fakeGraph({ 'POST /me/messages/AAA/createForward': { id: 'F2', body: { content: '' } }, 'DELETE /me/messages/F2': { _status: 204 } });
    await assert.rejects(graphMail({ fetch: f.fetch, token: mint }).forward(target, { uid: 'AAA', to: 'c@example.com' }, ctx), /nothing was sent$/);
    assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.path === '/me/messages/F2'));
    const g = fakeGraph({ 'POST /me/messages/AAA/createReply': { id: 'R3', toRecipients: [{ emailAddress: { address: 'x@example.com' } }], body: { content: '' } }, 'PATCH /me/messages/R3': {} });
    await assert.rejects(graphMail({ fetch: g.fetch, token: mint }).reply(target, { uid: 'AAA', body: 'ok' }, ctx), /the prepared message is in Drafts$/);
});

test('loop 6: a send that timed out never says the message is still in Drafts (it may have left)', async () => {
    const fetch = async (url, o = {}) => {
        const path = url.replace('https://graph.microsoft.com/v1.0', '');
        if (path === '/me/messages/AAA/createReply') return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'R4', toRecipients: [{ emailAddress: { address: 'x@example.com' } }], body: { content: '' } }) };
        if (path.endsWith('/send')) { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
        return { ok: true, status: 200, text: async () => '{}' };
    };
    const e = await graphMail({ fetch, token: mint }).reply(target, { uid: 'AAA', body: 'ok' }, ctx).catch((x) => x);
    assert.match(e.message, /may have been done: check before asking again$/);
});

test('loop 8: a move tells the new id; a delete whose folder cannot be checked says both outcomes', async () => {
    const f = fakeGraph({ 'POST /me/messages/M/move': { id: 'M2' } });
    assert.match((await graphMail({ fetch: f.fetch, token: mint }).move(target, { uid: 'M', mailbox: 'Trash' }, ctx)).text, /its id is now M2/);
    const g = fakeGraph({ 'DELETE /me/messages/X': { _status: 204 }, 'GET /me/messages/X': { parentFolderId: 'P' }, 'GET /me/mailFolders/deleteditems': { _status: 503 } });
    assert.match((await graphMail({ fetch: g.fetch, token: mint }).remove(target, { uid: 'X' }, ctx)).text, /unless it was in Deleted Items already \(that could not be checked\)/);
});

test('loop 49: a step before the send that timed out says nothing was sent, never "may have been done"', async () => {
    const fetch = async (url, o = {}) => {
        const path = url.replace('https://graph.microsoft.com/v1.0', '');
        if (path === '/me/messages/AAA/createReply') return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'R5', toRecipients: [{ emailAddress: { address: 'x@example.com' } }], body: { content: '' } }) };
        if (o.method === 'PATCH') { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }
        return { ok: true, status: 204, text: async () => '' };
    };
    const e = await graphMail({ fetch, token: mint }).reply(target, { uid: 'AAA', body: 'ok' }, ctx).catch((x) => x);
    assert.match(e.message, /did not answer in time -- nothing was sent$/);
});

test('loop 51: a Microsoft reply to one\'s own message goes to whom it was sent (never this box), card and act alike; attachments not a list is refused', async () => {
    const t = { title: 'O', config: { provider: 'microsoft', user: 'a@example.com' } };
    const f = fakeGraph({ 'POST /me/messages/AAA/createReply': { id: 'R6', toRecipients: [{ emailAddress: { address: 'a@example.com' } }], body: { content: '' } },
        'GET /me/messages/AAA': { toRecipients: [{ emailAddress: { address: 'bob@example.com' } }], from: { emailAddress: { address: 'a@example.com' } }, subject: 's' }, 'PATCH /me/messages/R6': {}, 'POST /me/messages/R6/send': { _status: 202 } });
    const r = await graphMail({ fetch: f.fetch, token: mint }).reply(t, { uid: 'AAA', body: 'ok' }, ctx);
    assert.match(r.text, /^Sent to bob@example\.com/);
    assert.deepEqual(f.calls.find((c) => c.method === 'PATCH').body.toRecipients.map((x) => x.emailAddress.address), ['bob@example.com']);
    const about = await graphMail({ fetch: f.fetch, token: mint }).about(t, { uid: 'AAA', body: 'ok' }, ctx, 'mail.reply');
    assert.deepEqual(about.replyTo.to, ['bob@example.com']);
    const { check } = await import('../server/verbs.mjs');
    assert.throws(() => check('mail.send', { target: 'm', to: 'x@example.com', subject: 's', body: 'b', attachments: { name: 'a', bytes: 'QQ==' } }), /attachments is a list/);
});

test('16-11: list, search and read also hand the mail as data (unread, files, the words as text), for a person\'s own view', async () => {
    const msg = { id: 'AAA', receivedDateTime: '2026-10-27T10:00:00Z', from: { emailAddress: { address: 'x@example.com' } }, subject: 'Hi', isRead: false, hasAttachments: true, internetMessageId: '<m1@example.com>' };
    const { fetch, calls } = fakeGraph({
        'GET /me/mailFolders/inbox/messages': { value: [msg], '@odata.nextLink': 'next' },
        'GET /me/messages': { value: [{ ...msg, isRead: true, hasAttachments: false }] },
        'GET /me/messages/AAA': { ...msg, toRecipients: [{ emailAddress: { address: 'me@example.com' } }], ccRecipients: [], body: { contentType: 'html', content: '<p>Bonjour</p><img src="https://example.com/t.png" onerror="bad()">' } },
        'GET /me/messages/AAA/attachments': { value: [{ name: 'devis.pdf', contentType: 'application/pdf', size: 4096 }] },
    });
    const g = graphMail({ fetch, token: mint });
    const l = await g.list({ ...target, id: 'box' }, {}, ctx);
    assert.match(decodeURIComponent(calls[0].path), /isRead,hasAttachments/);
    assert.deepEqual(l.data.messages[0], { id: 'AAA', ref: l.data.messages[0].ref, date: '2026-10-27T10:00:00Z', from: 'x@example.com', subject: 'Hi', unread: true, attachments: true });
    assert.match(l.data.messages[0].ref, /^mail:box\//);
    assert.equal(l.data.more, true);
    const s = await g.search(target, { text: 'Hi' }, ctx);
    assert.equal(s.data.messages[0].unread, false); assert.equal(s.data.messages[0].attachments, false); assert.equal(s.data.more, false);
    const r = await g.read(target, { uid: 'AAA' }, ctx);
    const m = r.data.message;
    assert.equal(m.from, 'x@example.com'); assert.equal(m.to, 'me@example.com'); assert.equal(m.cc, ''); assert.equal(m.subject, 'Hi');
    assert.equal(m.text, 'Bonjour'); assert.doesNotMatch(m.text, /img|onerror/);
    assert.deepEqual(m.attachments, [{ name: 'devis.pdf', type: 'application/pdf', size: 4096 }]);
    assert.equal(m.cut, false);
    assert.doesNotMatch(r.text, /"message"/);
});

test('a mail sent now gives its ref (by its Message-ID), so the chat offers to open it; a reply too (18-12)', async () => {
    const f = fakeGraph({ 'POST /me/messages': { id: 'D1', internetMessageId: '<d1@example.com>' }, 'POST /me/messages/D1/send': { _status: 202 },
        'POST /me/messages/O1/createReply': { id: 'R1', internetMessageId: '<r1@example.com>', toRecipients: [{ emailAddress: { address: 'c@example.com' } }], body: { content: '<html><body>q</body></html>' } },
        'PATCH /me/messages/R1': {}, 'POST /me/messages/R1/send': { _status: 202 } });
    const g = graphMail({ fetch: f.fetch, token: mint }); const t = { ...target, id: 'ms' };
    const r = await g.send(t, { to: 'c@example.com', subject: 'Devis', body: 'b' }, ctx);
    assert.match(decodeURIComponent(r.ref ?? ''), /d1@example\.com/, 'its ref, by its Message-ID');
    assert.match(r.text, /accepted by Microsoft; ref: /);
    assert.ok(f.calls.some((c) => c.path === '/me/messages/D1/send'), 'sent from its draft');
    const back = await g.reply(t, { uid: 'O1', body: 'ok' }, ctx);
    assert.match(decodeURIComponent(back.ref ?? ''), /r1@example\.com/, 'a reply\'s ref too');
});

test('a send refused after the draft: said, the prepared message left in Drafts', async () => {
    const f = fakeGraph({ 'POST /me/messages': { id: 'D1', internetMessageId: '<d1@example.com>' }, 'POST /me/messages/D1/send': { _status: 400, error: { message: 'refused' } } });
    await assert.rejects(() => graphMail({ fetch: f.fetch, token: mint }).send(target, { to: 'c@example.com', subject: 'S', body: 'b' }, ctx), /Drafts/);
});
