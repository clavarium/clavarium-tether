/* THE CLI, parsed and dispatched without a real Tether folder. read() turns a
 * command line into [verb, args]; run() is checked only up to where it reads a
 * local file, using a clean temp cwd that has no Tether folder above it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { read, run, HELP } from '../bin/cli.mjs';

const clean = mkdtempSync(join(tmpdir(), 'tether-cli-'));  /* no FOLDER here or above */
const opts = { cwd: clean, env: {} };

test('read parses calendar --from/--to as plain values, not files', () => {
    assert.deepEqual(read(['calendar', 'C', 'list', '--from', '2026-11-10', '--to', '2026-12-01'])[1],
        { target: 'C', from: '2026-11-10', to: '2026-12-01' });
});

test('run does NOT open calendar --from as a local file (the date stays a date)', async () => {
    const r = await run(['calendar', 'MyCal', 'list', '--from', '2026-11-10'], opts);
    assert.doesNotMatch(r.err, /cannot read 2026-11-10/, 'the window start must not be read as a filename');
});

test('run still reads files write --from as a local file', async () => {
    const r = await run(['files', 'Box', 'write', 'out.txt', '--from', join(clean, 'no-such-file')], opts);
    assert.match(r.err, /cannot read .*no-such-file/, 'files write --from keeps reading the local file');
});

test('read parses --category: repeatable and comma-split on create, none clears on update, one filter on list, and categories', () => {
    /* several categories on create (repeated and comma-joined both work) */
    assert.deepEqual(read(['calendar', 'C', 'create', '--title', 'Point', '--start', '2030-01-02T10:00:00', '--end', '2030-01-02T11:00:00', '--category', 'Internal', '--category', 'Board,Travel'])[1].categories,
        ['Internal', 'Board', 'Travel']);
    /* none clears on update */
    assert.deepEqual(read(['calendar', 'C', 'update', 'E1', '--category', 'none'])[1].categories, []);
    /* a single filter on list */
    assert.equal(read(['calendar', 'C', 'list', '--category', 'Travel'])[1].category, 'Travel');
    /* the categories subverb */
    assert.deepEqual(read(['calendar', 'C', 'categories'])[1], { target: 'C' });
});

test('read parses calendar category add/rename/delete', () => {
    assert.deepEqual(read(['calendar', 'C', 'category', 'add', 'Internal', '--color', 'blue'])[1], { target: 'C', name: 'Internal', color: 'blue' });
    assert.deepEqual(read(['calendar', 'C', 'category', 'rename', 'Old', '--to', 'New', '--color', 'green'])[1], { target: 'C', name: 'Old', to: 'New', color: 'green' });
    assert.deepEqual(read(['calendar', 'C', 'category', 'delete', 'Trip'])[1], { target: 'C', name: 'Trip' });
    assert.equal(read(['calendar', 'C', 'category', 'add'])[0] ?? read(['calendar', 'C', 'category', 'add']).refused ? true : false, true);
});

test('read parses mail attachment --out as a destination folder', () => {
    assert.deepEqual(read(['mail', 'Box', 'attachment', 'AAA', 'report.pdf', '--out', 'downloads'])[1], { target: 'Box', uid: 'AAA', which: 'report.pdf', out: 'downloads' });
});

test('read parses pending and withdraw', () => {
    assert.deepEqual(read(['pending'])[1], {});
    assert.deepEqual(read(['pending']).slice(0, 1), ['pending']);
    assert.deepEqual(read(['withdraw', 'req-123'])[1], { id: 'req-123' });
    assert.deepEqual(read(['withdraw', 'req-123', 'sent', 'by', 'mistake'])[1], { id: 'req-123', reason: 'sent by mistake' });
    assert.ok(read(['withdraw']).refused, 'withdraw needs an id');
});

/* AN EXTERNAL MCP SERVER, BY COMMAND (11-11): for an agent without MCP tools of its own. */
test('mcp: its tools listed from the folder, one called as the same mcp.call; bad arguments refused', async () => {
    assert.deepEqual(read(['mcp', 'crm']), ['mcp.tools', { target: 'crm' }]);
    assert.deepEqual(read(['mcp', 'crm', 'search', '{"q": "Ann"}', '--why', 'find her']), ['mcp.call', { target: 'crm', tool: 'search', arguments: { q: 'Ann' }, why: 'find her' }]);
    assert.deepEqual(read(['mcp', 'crm', 'list']), ['mcp.call', { target: 'crm', tool: 'list', arguments: {} }]);
    assert.match(read(['mcp']).refused, /mcp TARGET/);
    assert.match(read(['mcp', 'crm', 'search', 'not json']).refused, /one JSON object/);
    assert.match(read(['mcp', 'crm', 'search', '[1]']).refused, /one JSON object/);
    /* Listed from the folder the keeper writes, nothing asked. */
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'tether-mcp-'));
    mkdirSync(join(dir, '.tether'));
    writeFileSync(join(dir, '.tether', 'tools.json'), JSON.stringify({ tools: [
        { name: 'crm-search', target: 'crm', tool: 'search', description: 'Find a contact', inputSchema: { type: 'object', properties: { q: { type: 'string' }, why: { type: 'string' } }, required: ['q'] } },
        { name: 'other-x', target: 'other', tool: 'x', description: 'X' }] }));
    const r = await run(['mcp', 'crm'], { cwd: dir, env: {} });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /1 tools of crm/);
    assert.match(r.out, /search: Find a contact\n {6}args: q\* \(string\)/);
    assert.doesNotMatch(r.out, /other|why \(/);
    const none = await run(['mcp', 'nope'], { cwd: dir, env: {} });
    assert.equal(none.code, 1); assert.match(none.err, /No tools of nope here/);
});

test('help in two steps (29-11): the kinds first, then one kind\'s commands; every command of the full list is under one kind', async () => {
    const top = (await run(['--help'])).out;
    assert.match(top, /calendar +a calendar: its calendars \(shared ones too\)/);
    assert.doesNotMatch(top, /calendar TARGET list/, 'not every command at once');
    assert.ok(top.split('\n').length < 30, 'short');
    for (const ask of [['help', 'calendar'], ['help', 'agenda'], ['calendar', '--help'], ['calendar', 'cal-x', '--help']]) {
        const out = (await run(ask)).out;
        assert.match(out, /calendar TARGET calendars/, ask.join(' '));
        assert.doesNotMatch(out, /mail TARGET/, ask.join(' '));
    }
    assert.equal((await run(['help', 'all'])).out, `${HELP}\n`);
    /* Nothing lost: each command line of the full list is shown by one kind (serve aside: not an agent's). */
    const shown = new Set();
    for (const k of ['terminal', 'files', 'mail', 'calendar', 'contacts', 'browser', 'mcp']) for (const l of (await run(['help', k])).out.split('\n')) shown.add(l);
    const missing = HELP.split('\n').filter((l) => l.startsWith('  tether ') && !/^  tether (serve|pending|notices|withdraw|lease|propose)\b/.test(l) && l.trim() !== 'tether' && !/^  tether +your targets/.test(l) && !shown.has(l));
    assert.deepEqual(missing, []);
});

test('calendar calendars and --calendar (29-11): the account\'s calendars, one of them read', () => {
    assert.deepEqual(read(['calendar', 'cal-x', 'calendars']), ['calendar.calendars', { target: 'cal-x' }]);
    assert.equal(read(['calendar', 'cal-x', 'list', '--calendar', 'team@example.org'])[1].calendar, 'team@example.org');
    assert.deepEqual(read(['calendar', 'cal-x', 'read', 'ev1', '--calendar', 'team@example.org']), ['calendar.read', { target: 'cal-x', id: 'ev1', calendar: 'team@example.org' }]);
});

test('--calendar on the calendar verbs that write too (29-11)', () => {
    assert.equal(read(['calendar', 'cal-x', 'delete', 'ev1', '--calendar', 'team@example.org'])[1].calendar, 'team@example.org');
    assert.equal(read(['calendar', 'cal-x', 'create', '--title', 'T', '--start', '2030-01-02T09:00', '--end', '2030-01-02T10:00', '--calendar', 'team@example.org'])[1].calendar, 'team@example.org');
    assert.equal(read(['calendar', 'cal-x', 'list'])[1].calendar, undefined);
});

/* ---- THE COMMON CONVENTION (13-12, as docket and binder): one text per verb, an unknown option refused,
   --help never acts, lists as commas or the option again, --name=value and --. ---- */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { helpOf, verbHelp, OPTION_KINDS } from '../bin/cli.mjs';
import { VERBS as HELPS, DIGEST } from '../server/help.mjs';
import { TOOLS, asked } from '../server/mcp.mjs';
import { mcpArgOf } from '../server/help.mjs';

/* One working command line for each verb of the command. */
const SAMPLE = {
    targets: [], pending: ['pending'], notices: ['notices'], withdraw: ['withdraw', 'r1'], lease: ['lease', '{"why":"w","minutes":5,"estimate":3,"lines":[]}'], 'lease.end': ['lease-end'], propose: ['propose', 'host', 'machine', 'memory=4G'],
    'terminal.run': ['run', 'web', 'ls'], 'terminal.open': ['open', 'web'], 'terminal.read': ['read', 'web'], 'terminal.type': ['type', 'web', 'q'],
    'files.list': ['files', 'w', 'list'], 'files.read': ['files', 'w', 'read', 'a'], 'files.search': ['files', 'w', 'search', 'x'], 'files.download': ['files', 'w', 'download', 'a'], 'files.write': ['files', 'w', 'write', 'a', '--text', 't'],
    'files.move': ['files', 'w', 'move', 'a', 'b'], 'files.delete': ['files', 'w', 'delete', 'a'],
    'mcp.tools': ['mcp', 'crm'], 'mcp.call': ['mcp', 'crm', 'search', '{}'],
    'browser.tabs': ['browser', 'b', 'tabs'], 'browser.open': ['browser', 'b', 'open', 'https://example.com'], 'browser.shot': ['browser', 'b', 'shot'], 'browser.html': ['browser', 'b', 'html'],
    'browser.console': ['browser', 'b', 'console'], 'browser.eval': ['browser', 'b', 'eval', '1'], 'browser.click': ['browser', 'b', 'click', '#go'], 'browser.type': ['browser', 'b', 'type', 'hi'],
    'browser.key': ['browser', 'b', 'key', 'Enter'], 'browser.scroll': ['browser', 'b', 'scroll'], 'browser.drag': ['browser', 'b', 'drag', '1,1', '2,2'], 'browser.upload': ['browser', 'b', 'upload', '#f', join(clean, 'none.csv')],
    'mail.list': ['mail', 'box', 'list'], 'mail.read': ['mail', 'box', 'read', '7'], 'mail.source': ['mail', 'box', 'source', '7'], 'mail.open': ['mail', 'box', 'open', 'mail:box/x@example.com'],
    'mail.attachment': ['mail', 'box', 'attachment', '7', '1'], 'mail.search': ['mail', 'box', 'search', 'x'], 'mail.move': ['mail', 'box', 'move', '7', 'Archive'], 'mail.flag': ['mail', 'box', 'flag', '7', 'read'],
    'mail.delete': ['mail', 'box', 'delete', '7'], 'mail.send': ['mail', 'box', 'send', '--to', 'a@example.com', '--subject', 's', '--body', 'b'], 'mail.reply': ['mail', 'box', 'reply', '7', '--body', 'b'],
    'mail.forward': ['mail', 'box', 'forward', '7', '--to', 'a@example.com'],
    'calendar.calendars': ['calendar', 'c', 'calendars'], 'calendar.list': ['calendar', 'c', 'list'], 'calendar.read': ['calendar', 'c', 'read', 'e1'], 'calendar.freebusy': ['calendar', 'c', 'freebusy', 'a@example.com'],
    'calendar.create': ['calendar', 'c', 'create', '--title', 't', '--start', '2030-01-01T10:00', '--end', '2030-01-01T11:00'], 'calendar.update': ['calendar', 'c', 'update', 'e1'],
    'calendar.categories': ['calendar', 'c', 'categories'], 'calendar.category-add': ['calendar', 'c', 'category', 'add', 'In'], 'calendar.category-rename': ['calendar', 'c', 'category', 'rename', 'In'],
    'calendar.category-delete': ['calendar', 'c', 'category', 'delete', 'In'], 'calendar.attach': ['calendar', 'c', 'attach', 'e1', join(clean, 'none.pdf')], 'calendar.detach': ['calendar', 'c', 'detach', 'e1', '1'],
    'calendar.delete': ['calendar', 'c', 'delete', 'e1'], 'calendar.respond': ['calendar', 'c', 'respond', 'e1', 'accept'],
    'contacts.list': ['contacts', 'ab', 'list'], 'contacts.search': ['contacts', 'ab', 'search', 'Ann'], 'contacts.read': ['contacts', 'ab', 'read', 'c1'], 'contacts.create': ['contacts', 'ab', 'create', '--name', 'Ann'],
    'contacts.update': ['contacts', 'ab', 'update', 'c1'], 'contacts.delete': ['contacts', 'ab', 'delete', 'c1'], 'contacts.attach': ['contacts', 'ab', 'attach', 'c1', join(clean, 'none.jpg')],
    serve: ['serve'],
};
const COMMANDS = Object.keys(HELPS).filter((op) => HELPS[op].usage);

test('the convention: an option a command does not know is refused (exit 64, did you mean, its usage), nothing asked', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tether-conv-'));
    mkdirSync(join(home, '.tether'));
    const say = (...argv) => run(argv, { cwd: home, env: {}, wait: 100 });
    /* Until 0.1.3, "--bogus 1" on a send passed: the mail went, the option was dropped. */
    let r = await say('mail', 'box', 'send', '--to', 'a@example.com', '--subject', 's', '--body', 'b', '--bogus', '1');
    assert.equal(r.code, 64);
    assert.match(r.err, /^tether mail send does not know --bogus \(it knows --to, --subject, --body,.*\)\. Usage: tether mail TARGET send --to /);
    assert.match(r.err, /More: tether mail send --help\.\n$/);
    assert.match((await say('mail', 'box', 'send', '--to', 'a@example.com', '--subjet', 's', '--body', 'b')).err, /does not know --subjet; did you mean --subject\?/);
    assert.match((await say('mail', 'box', 'move', '7', 'Archive', '--mailbox', 'INBOX')).err, /does not know --mailbox: the folder a message is moved from is --from FOLDER/);
    assert.match((await say('run', 'web', 'git', 'log', '--oneline')).err, /in quotes, or after --/);
    assert.match((await say('mail', 'box', 'list', '--mailbox', 'A', '--mailbox', 'B')).err, /--mailbox is given twice/);
    assert.match((await say('open', 'web', '--why')).err, /--why needs a value/);
    assert.match((await say('type', 'web', 'q', '--enter=yes')).err, /--enter takes no value/);
    assert.match((await say('pending', 'x')).err, /tether pending takes nothing more/);
    assert.match((await say('files', 'w', 'read', 'a', 'b')).err, /takes 1 word after its target/);
    assert.match((await say('calendar', 'c', 'list', '--category', 'A,B')).err, /one category, not 2/);
    assert.match((await say('calendar', 'c', 'list', '--from', 'a', '--since', 'b')).err, /--since and --from are the same here/);
    assert.match((await say('mial')).err, /^Unknown: mial\. Did you mean mail\?/);
    assert.match((await say('mail', 'box', 'sned')).err, /Did you mean send\?/);
    for (const [op, argv] of Object.entries(SAMPLE)) if (op !== 'serve') assert.match(read([...argv, '--surely-not', 'v']).refused ?? '', /does not know --surely-not/, op);
    assert.equal(existsSync(join(home, '.tether', 'asks.jsonl')), false, 'nothing was asked');
});

test('the convention: --help or -h anywhere before --, and help KIND VERB, print help and never act', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tether-conv-'));
    mkdirSync(join(home, '.tether'));
    const say = (...argv) => run(argv, { cwd: home, env: {}, wait: 100 });
    for (const argv of [['mail', 'box', 'send', '--to', 'a@example.com', '--help'], ['mail', 'send', '--help'], ['help', 'mail', 'send'], ['mail', 'box', 'send', '-h'], ['help', 'mail-send'], ['help', 'mail.send']]) {
        assert.deepEqual(await say(...argv), { code: 0, out: `${verbHelp('mail.send')}\n`, err: '' }, argv.join(' '));
    }
    for (const op of COMMANDS) {
        const r = await say(...(op === 'targets' ? ['targets'] : SAMPLE[op]), '--help');
        /* tether mcp TARGET --help: the two mcp commands, as tether help mcp. */
        assert.equal(r.code, 0, op); assert.equal(r.out, op === 'mcp.tools' ? `${helpOf('mcp')}\n` : `${verbHelp(op)}\n`, op);
    }
    assert.equal((await say('run', 'web', 'rm', '-rf', 'x', '-h')).out, `${verbHelp('terminal.run')}\n`);
    assert.equal((await say('terminal', 'web', 'run', '--help')).out, `${verbHelp('terminal.run')}\n`);
    assert.equal((await say('calendar', 'c', 'category', 'rename', 'Old', '--help')).out, `${verbHelp('calendar.category-rename')}\n`);
    assert.equal((await say('help', 'all')).out, `${HELP}\n`);
    assert.equal((await say('--help')).out, `${helpOf()}\n`);
    assert.equal((await say('help')).out, `${helpOf()}\n`);
    assert.equal((await say('-h')).out, `${helpOf()}\n`);
    assert.equal((await say('nope', '--help')).code, 64);
    assert.equal(existsSync(join(home, '.tether', 'asks.jsonl')), false, 'nothing was asked');
    /* After --, all is words: --help typed into a terminal, a command's own options. */
    assert.deepEqual(read(['type', 'web', '--', '--help']), ['terminal.type', { target: 'web', text: '--help', enter: false }]);
    assert.deepEqual(read(['run', 'web', '--', 'git', 'log', '--oneline']), ['terminal.run', { target: 'web', command: 'git log --oneline' }]);
    assert.equal((await say('type', 'web', '--', '-h')).code, 3, 'asked (nobody keeps it here), not helped');
});

test('the convention: every form the help and Clavarium\'s startup texts gave is still read', () => {
    const d = mkdtempSync(join(tmpdir(), 'tether-forms-')); const f = join(d, 'a.txt'); writeFileSync(f, 'A');
    const forms = [
        /* Clavarium: guide.mjs and CLAVARIUM.md */
        [['mcp', 'annotepage'], 'mcp.tools'], [['mcp', 'annotepage', 'requests_open', '{}'], 'mcp.call'], [['mcp', 'crm', 'search', '{"q": 1}', '--why', 'w'], 'mcp.call'],
        [['lease', '{"why":"w","minutes":45,"estimate":120,"lines":[{"target":"T","actions":["mail.move"],"scope":"Invoices"}]}'], 'lease'],
        [['notices'], 'notices'], [['browser', 'b', 'open', 'https://example.com'], 'browser.open'], [['browser', 'b', 'html', '--readable'], 'browser.html'],
        /* README */
        [[], 'targets'], [['run', 'web', 'sudo apt upgrade -y', '--why', 'Installs 14 updates.'], 'terminal.run'], [['files', 'web', 'read', '~/site/index.html'], 'files.read'], [['type', 'web', 'top', '--enter'], 'terminal.type'],
        /* tether help all, until 0.1.3 */
        [['targets'], 'targets'], [['pending'], 'pending'], [['notices', '--all'], 'notices'], [['withdraw', 'r1', 'sent', 'by', 'mistake'], 'withdraw'], [['withdraw', 'r1', '--reason', 'x'], 'withdraw'], [['lease-end'], 'lease.end'],
        [['run', 'web', 'make', '--timeout', '120'], 'terminal.run'], [['open', 'web'], 'terminal.open'], [['read', 'web', '--lines', '10'], 'terminal.read'],
        [['files', 'w', 'list', 'src'], 'files.list'], [['files', 'w', 'search', 'todo', '--in', 'src'], 'files.search'], [['files', 'w', 'write', 'a', '--text', 'x'], 'files.write'], [['files', 'w', 'write', 'a', '--from', f], 'files.write'],
        [['files', 'w', 'move', 'a', 'b'], 'files.move'], [['files', 'w', 'delete', 'a'], 'files.delete'],
        [['browser', 'b', 'tabs'], 'browser.tabs'], [['browser', 'b', 'open', 'https://example.com', '--tab', '3'], 'browser.open'], [['browser', 'b', 'shot', '--tab', '3'], 'browser.shot'],
        [['browser', 'b', 'html', '--tab', '3', '--selector', 'main', '--readable'], 'browser.html'], [['browser', 'b', 'console', '--tab', '3', '--lines', '5'], 'browser.console'], [['browser', 'b', 'eval', 'document.title', '--tab', '3'], 'browser.eval'],
        [['browser', 'b', 'click', '#go', '--tab', '3'], 'browser.click'], [['browser', 'b', 'click', '--x', '10', '--y', '20'], 'browser.click'], [['browser', 'b', 'type', 'hi', '--selector', '#q', '--fast', '--tab', '3'], 'browser.type'],
        [['browser', 'b', 'key', 'Enter', '--selector', '#q'], 'browser.key'], [['browser', 'b', 'scroll', '--dx', '0', '--dy', '-300', '--selector', 'main'], 'browser.scroll'], [['browser', 'b', 'drag', '1,1', '#to', '--tab', '3'], 'browser.drag'],
        [['browser', 'b', 'upload', '#file', f, '--name', 'n.txt', '--tab', '3'], 'browser.upload'],
        [['mail', 'box', 'list', '--mailbox', 'Sent', '--since', '2026-11-01', '--before', '2026-12-01'], 'mail.list'], [['mail', 'box', 'read', '7', '--mailbox', 'Sent'], 'mail.read'], [['mail', 'box', 'source', '7', '--mailbox', 'Sent'], 'mail.source'],
        [['mail', 'box', 'open', 'mail:box/x@example.com'], 'mail.open'], [['mail', 'box', 'attachment', '7', 'report.pdf'], 'mail.attachment'], [['mail', 'box', 'search', 'invoice', '--mailbox', 'Sent'], 'mail.search'],
        [['mail', 'box', 'move', '7', 'Archive', '--from', 'INBOX'], 'mail.move'], [['mail', 'box', 'flag', '7', 'unread', '--mailbox', 'Sent'], 'mail.flag'], [['mail', 'box', 'delete', '7'], 'mail.delete'],
        [['mail', 'box', 'send', '--to', 'a@example.com,b@example.com', '--subject', 's', '--body', 'b', '--cc', 'c@example.com', '--attach', f], 'mail.send'],
        [['mail', 'box', 'reply', '7', '--body', 'ok', '--all', '--draft', '--bcc', 'h@example.com', '--format', 'text', '--no-signature'], 'mail.reply'], [['mail', 'box', 'forward', '7', '--to', 'e@example.com', '--keep', 'none', '--at', '2030-01-01T08:30'], 'mail.forward'],
        [['calendar', 'c', 'calendars'], 'calendar.calendars'], [['calendar', 'c', 'list', '--from', '2026-11-10', '--to', '2026-12-01', '--calendar', 'team'], 'calendar.list'], [['calendar', 'c', 'list', '--category', 'Travel'], 'calendar.list'],
        [['calendar', 'c', 'read', 'e1', '--calendar', 'team'], 'calendar.read'], [['calendar', 'c', 'freebusy', 'a@example.com,b@example.com', '--from', '2026-11-10', '--to', '2026-11-11'], 'calendar.freebusy'],
        [['calendar', 'c', 'create', '--title', 't', '--start', '2030-01-01T10:00', '--end', '2030-01-01T11:00', '--where', 'P', '--notes', 'n', '--with', 'a@example.com', '--category', 'Internal', '--online', 'none'], 'calendar.create'],
        [['calendar', 'c', 'update', 'e1', '--title', 't', '--start', 's', '--end', 'e', '--where', 'w', '--notes', 'n', '--with', 'a@example.com', '--category', 'none', '--online', 'teams'], 'calendar.update'],
        [['calendar', 'c', 'categories'], 'calendar.categories'], [['calendar', 'c', 'category', 'add', 'Internal', '--color', 'blue'], 'calendar.category-add'],
        [['calendar', 'c', 'category', 'rename', 'Old', '--to', 'New', '--color', 'green'], 'calendar.category-rename'], [['calendar', 'c', 'category', 'delete', 'Name'], 'calendar.category-delete'],
        [['calendar', 'c', 'attach', 'e1', f, '--share'], 'calendar.attach'], [['calendar', 'c', 'detach', 'e1', '1'], 'calendar.detach'], [['calendar', 'c', 'delete', 'e1'], 'calendar.delete'],
        [['calendar', 'c', 'respond', 'e1', 'decline', '--comment', 'sorry'], 'calendar.respond'],
        [['contacts', 'ab', 'list'], 'contacts.list'], [['contacts', 'ab', 'search', 'Ann'], 'contacts.search'], [['contacts', 'ab', 'read', 'c1'], 'contacts.read'],
        [['contacts', 'ab', 'create', '--name', 'Ann', '--email', 'a@example.com', '--phone', '1'], 'contacts.create'], [['contacts', 'ab', 'update', 'c1', '--name', 'A', '--email', 'e', '--phone', 'p', '--type', 'work'], 'contacts.update'],
        [['contacts', 'ab', 'delete', 'c1'], 'contacts.delete'], [['contacts', 'ab', 'attach', 'c1', f], 'contacts.attach'],
        /* the other words added: terminal TARGET VERB, --since/--until, --reason as --why */
        [['terminal', 'web', 'run', 'ls'], 'terminal.run'], [['terminal', 'web', 'read'], 'terminal.read'], [['calendar', 'c', 'list', '--since', 'a', '--until', 'b'], 'calendar.list'],
    ];
    for (const [argv, op] of forms) assert.equal(read(argv)[0], op, `${argv.join(' ')}: ${read(argv).refused ?? ''}`);
    assert.deepEqual(read(['terminal', 'web', 'run', 'ls', '-la']), read(['run', 'web', 'ls', '-la']));
    assert.deepEqual(read(['run', 'web', 'ls', '-la'])[1].command, 'ls -la', 'one dash stays a word, as it always did');
    assert.deepEqual(read(['calendar', 'c', 'list', '--since', 'a', '--until', 'b']), read(['calendar', 'c', 'list', '--from', 'a', '--to', 'b']));
    assert.deepEqual(read(['withdraw', 'r1', '--why', 'oops']), read(['withdraw', 'r1', '--reason', 'oops']));
    /* --why on every verb: kept where a person approves, left out of a read. */
    for (const [op, argv] of Object.entries(SAMPLE)) if (op !== 'serve') assert.doesNotMatch(read([...argv, '--why', 'w']).refused ?? '', /does not know/, op);
    assert.deepEqual(read(['files', 'w', 'read', 'a', '--why', 'w']), read(['files', 'w', 'read', 'a']));
    assert.equal(read(['files', 'w', 'delete', 'a', '--why', 'w'])[1].why, 'w');
    assert.match(HELP, /--why: one line for the person; any verb/);
    assert.ok(read(['withdraw', 'r1', 'oops', '--reason', 'x']).refused, 'the reason once');
});

test('the convention: lists as commas or the option again; --name=value; --to and --from per command', () => {
    const send = (...more) => read(['mail', 'box', 'send', '--subject', 's', '--body', 'b', ...more])[1];
    assert.equal(send('--to', 'a@example.com', '--to', 'b@example.com').to, 'a@example.com,b@example.com');
    assert.equal(send('--to', 'a@example.com,b@example.com').to, 'a@example.com,b@example.com');
    assert.equal(send('--to=a@example.com', '--cc', 'c@example.com', '--cc', 'd@example.com').cc, 'c@example.com,d@example.com');
    assert.equal(read(['mail', 'box', 'forward', '7', '--to', 'e@example.com', '--keep', 'a.pdf', '--keep', 'b.pdf'])[1].keep, 'a.pdf,b.pdf');
    assert.equal(read(['calendar', 'c', 'create', '--title', 't', '--start', 's', '--end', 'e', '--with', 'a@example.com', '--with', 'b@example.com'])[1].with, 'a@example.com,b@example.com');
    assert.equal(read(['calendar', 'c', 'freebusy', 'a@example.com', 'b@example.com'])[1].who, 'a@example.com,b@example.com');
    assert.equal(read(['files', 'w', 'write', 'a', '--text=x = y'])[1].text, 'x = y');
    /* --to: recipients on mail, a window's end on a calendar, a new name on a category -- each as its help says. */
    assert.equal(read(['calendar', 'c', 'list', '--to', '2026-12-01'])[1].to, '2026-12-01');
    assert.equal(read(['calendar', 'c', 'category', 'rename', 'Old', '--to', 'New'])[1].to, 'New');
    assert.equal(read(['mail', 'box', 'move', '7', 'Archive', '--from', 'Sent'])[1].from, 'Sent');
    assert.equal(read(['calendar', 'c', 'freebusy', 'a@example.com', '--from', '2026-11-10'])[1].from, '2026-11-10');
    assert.match(verbHelp('mail.send'), /--to here: the recipients/);
    assert.match(verbHelp('calendar.list'), /--from, --to here: the window's start and end/);
    assert.match(verbHelp('calendar.category-rename'), /--to here: the new name/);
    assert.match(verbHelp('files.write'), /--from here: a file of this machine/);
    assert.match(verbHelp('mail.move'), /--from here: the folder the message is in/);
});

test('one text per verb: the MCP description is its text; every option the command takes is in its help, its MCP tool and the parser', () => {
    for (const tool of TOOLS) {
        const op = Object.keys(HELPS).find((k) => HELPS[k].tool === tool.name);
        assert.ok(op, `${tool.name} has its text in server/help.mjs`);
        assert.equal(tool.description, HELPS[op].text, tool.name);
    }
    for (const op of COMMANDS) {
        const v = HELPS[op];
        assert.ok(HELP.includes(v.short), `${op} in tether help all`);
        for (const u of v.usage) assert.ok(HELP.includes(u), `${u} in tether help all`);
        assert.ok(verbHelp(op).includes(v.text), op);
        const tool = v.tool && TOOLS.find((t) => t.name === v.tool);
        for (const [option, kind] of Object.entries(v.options)) {
            assert.ok(verbHelp(op).includes(option), `${option} missing from the help of ${op}`);
            assert.equal(OPTION_KINDS[option], kind === 'flag' ? 'flag' : 'value', `${option}: a flag everywhere, or a value everywhere`);
            if (tool) { const arg = mcpArgOf(op, option); if (arg !== null) assert.ok(tool.inputSchema.properties[arg], `${option} of ${op}: no ${arg} in the MCP tool ${tool.name}`); }
            if (op !== 'serve') assert.doesNotMatch(read([...SAMPLE[op], ...(kind === 'flag' ? [option] : [option, 'v'])]).refused ?? '', /does not know|takes no value/, `${op} ${option}`);
        }
    }
    for (const option of ['--dir', '--help', '--version', '--why']) assert.ok(HELP.includes(option), option);
    assert.ok(helpOf().split('\n').length < 30, 'the first help stays short');
});

test('MCP: a list as an array or with commas', () => {
    assert.equal(asked('mail-send', { target: 'box', to: ['a@example.com', ' b@example.com'], subject: 's', body: 'b' })[1].to, 'a@example.com,b@example.com');
    assert.equal(asked('mail-send', { target: 'box', to: 'a@example.com,b@example.com', subject: 's', body: 'b' })[1].to, 'a@example.com,b@example.com');
    assert.equal(asked('calendar-freebusy', { target: 'c', who: ['a@example.com', 'b@example.com'] })[1].who, 'a@example.com,b@example.com');
    assert.equal(asked('calendar-attach', { target: 'c', id: 'e1', attach: 'QQ==', calendar: 'team' })[1].calendar, 'team');
});

test('the digest: three lines after a plain "tether", only when the session has not seen it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tether-digest-'));
    const dir = join(home, '.tether'); mkdirSync(dir);
    /* A keeper of a few lines: answers each ask ok. */
    const { lines } = await import('../server/mcp.mjs');
    const { appendFileSync } = await import('node:fs');
    const done = new Set();
    const timer = setInterval(() => { for (const a of lines(join(dir, 'asks.jsonl'))) if (!done.has(a.id)) { done.add(a.id); appendFileSync(join(dir, 'answers.jsonl'), `${JSON.stringify({ ask: a.id, ok: true, text: `${a.op} here` })}\n`); } }, 20);
    let first = true;
    const digest = () => { const was = first; first = false; return was; };
    assert.equal(DIGEST.split('\n').length, 3);
    try {
        const one = await run([], { cwd: home, env: {}, wait: 3000, digest });
        assert.equal(one.code, 0, one.err);
        assert.equal(one.out, `targets here\n\n${DIGEST}\n`);
        const two = await run([], { cwd: home, env: {}, wait: 3000, digest });
        assert.equal(two.out, 'targets here\n');
        const other = await run(['pending'], { cwd: home, env: {}, wait: 3000, digest: () => true });
        assert.equal(other.out, 'pending here\n', 'only after the targets');
    } finally { clearInterval(timer); }
});
