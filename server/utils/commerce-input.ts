import { OrderError, isUuid } from './errors'

export function commerceRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new OrderError('VALIDATION', 'Input wajib berupa objek JSON.')
  return value as Record<string, unknown>
}
export function commerceText(value: unknown, field: string, max = 1000, required = true): string {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new OrderError('VALIDATION', `${field} harus berupa teks.`)
  const text = typeof value === 'string' ? value.trim() : ''
  if ((required && !text) || text.length > max) throw new OrderError('VALIDATION', `${field} ${required ? 'wajib diisi dan ' : ''}maksimal ${max} karakter.`)
  return text
}
export function commerceMoney(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 999_999_999_999.99 || Math.abs(Math.round(value * 100) - value * 100) > 0.0001) throw new OrderError('VALIDATION', `${field} wajib nominal nonnegatif dengan maksimal dua desimal.`)
  return value
}
export function commerceUuid(value: unknown, field: string): string {
  if (!isUuid(value)) throw new OrderError('VALIDATION', `${field} harus UUID valid.`)
  return value as string
}
export function commerceFulfillment(value: unknown): Record<string, unknown> {
  const input = commerceRecord(value)
  if (input.method !== 'PICKUP' && input.method !== 'DELIVERY') throw new OrderError('VALIDATION', 'Metode penerimaan wajib PICKUP atau DELIVERY.')
  const notes = commerceText(input.notes, 'Catatan penerimaan', 1000, false)
  if (input.method === 'PICKUP') return { method: 'PICKUP', ...(notes ? { notes } : {}) }
  const phone = commercePhone(input.phone, 'Telepon penerima')
  return { method: 'DELIVERY', recipient: commerceText(input.recipient, 'Nama penerima', 100), phone, address: commerceText(input.address, 'Alamat penerima', 2000), ...(notes ? { notes } : {}) }
}
export function commercePhone(value: unknown, field: string): string {
  const phone = commerceText(value, field, 30)
  const digits = phone.replace(/\D/g, '').length
  if (!/^[+\d\s().-]+$/.test(phone) || digits < 8 || digits > 15) throw new OrderError('VALIDATION', `${field} harus nomor telepon 8-15 angka.`)
  return phone
}
