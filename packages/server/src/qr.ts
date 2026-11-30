import qrcode from 'qrcode-generator'

/**
 * Encodes text as a QR code and returns it as rows of '0'/'1' ('1' = dark module).
 * The matrix travels in the welcome message, so the TV needs no QR library and no extra HTTP route.
 */
export function encodeQr(text: string): string[] {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const size = qr.getModuleCount()
  const rows: string[] = []
  for (let r = 0; r < size; r++) {
    let row = ''
    for (let c = 0; c < size; c++) row += qr.isDark(r, c) ? '1' : '0'
    rows.push(row)
  }
  return rows
}
