import qrcode from 'qrcode-generator';

/** Text as UTF-8 bytes in a "binary string", so names in any language survive the QR code. */
function utf8(s: string) {
  return encodeURIComponent(s).replace(/%([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** The dark/light squares of a QR code for this text (pure JavaScript; no network needed). */
export function qrMatrix(text: string): boolean[][] {
  const q = qrcode(0, 'M');
  q.addData(utf8(text), 'Byte');
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}
