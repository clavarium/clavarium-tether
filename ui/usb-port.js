/* A PORT LENT BY THE CABLE COMPONENT. The page has one owner of the USB cable; the modules that
 * flash, listen or talk (device-flash, device-log, device-talk) get their port from it instead
 * of asking the person to choose one:
 *
 *   run(args, { port, expect })
 *     port    a serial port (closed), or a function giving one (or a promise of one); `null`
 *             or nothing given back = no device is plugged. Left out (undefined): the old way,
 *             the person chooses in the browser's list.
 *     expect  { usbVendorId, usbProductId } (either): the port must be that device.
 *
 * A lent port the module cannot use is said by one word at the start of the text and in `kind`:
 *   absent  no device (none lent, or the cable was pulled out)
 *   busy    somebody holds it: already open, or opened by another page or program
 *   wrong   not a serial port, or not the device expected
 * The module opens what it was lent and closes it again; it never touches a port found open.
 */

export const KINDS = Object.freeze(['absent', 'busy', 'wrong']);

export const refusal = (kind, text) => ({ ok: false, kind, text: `${kind}: ${text}` });

/* Is a port lent at all? (`undefined` = no, the person chooses.) */
export const isLent = (port) => port !== undefined;

/* The port to use, or a refusal `{ ok:false, kind, text }` to give back as it is. */
export async function lend(port, expect) {
    let p = port;
    try { if (typeof p === 'function') p = await p(); else p = await p; } catch (error) {
        return refusal('absent', String(error?.message ?? error));
    }
    if (p === null || p === undefined) return refusal('absent', 'no device is plugged in');
    if (typeof p !== 'object' || typeof p.open !== 'function' || typeof p.close !== 'function') return refusal('wrong', 'this is not a serial port');
    if (expect && (expect.usbVendorId !== undefined || expect.usbProductId !== undefined)) {
        const info = (typeof p.getInfo === 'function' ? p.getInfo() : null) ?? {};
        if ((expect.usbVendorId !== undefined && info.usbVendorId !== expect.usbVendorId)
            || (expect.usbProductId !== undefined && info.usbProductId !== expect.usbProductId)) return refusal('wrong', 'this is not the device expected');
    }
    if (p.readable || p.writable) return refusal('busy', 'the port is already open: something else uses it');
    return { port: p };
}

/* What a failure at the opening means, or null when it is none of the three. */
export function kindOf(error) {
    const name = String(error?.name ?? '');
    const text = String(error?.message ?? error ?? '');
    if (name === 'InvalidStateError' || name === 'NetworkError' || /already open|in use|busy|resource busy|access denied|failed to open|unable to claim|claim/i.test(text)) return 'busy';
    if (name === 'NotFoundError' || /lost|disconnected|no such device|not found/i.test(text)) return 'absent';
    return null;
}

/* The refusal an opening error makes, for a lent port only. */
export const openRefusal = (error) => { const kind = kindOf(error); return kind ? refusal(kind, String(error?.message ?? error)) : null; };
