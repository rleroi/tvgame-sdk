/**
 * Small validators for action payloads. Payloads come from phones and are untrusted:
 * every action declares a validator, and the game only ever sees what the validator returned.
 */

/** Returned by a validator to reject a payload. */
export const invalid: unique symbol = Symbol('invalid')
export type Invalid = typeof invalid

export type Validator<T> = (raw: unknown) => T | Invalid

export type Infer<V> = V extends Validator<infer T> ? T : never

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export const v = {
  /** For actions without a payload. */
  none(): Validator<undefined> {
    return (raw) => (raw === undefined || raw === null ? undefined : invalid)
  },

  boolean(): Validator<boolean> {
    return (raw) => (typeof raw === 'boolean' ? raw : invalid)
  },

  /** Integer in [min, max]. */
  int(min: number, max: number): Validator<number> {
    return (raw) => (typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max ? raw : invalid)
  },

  /** Finite number in [min, max]. */
  number(min: number, max: number): Validator<number> {
    return (raw) => (typeof raw === 'number' && Number.isFinite(raw) && raw >= min && raw <= max ? raw : invalid)
  },

  /** String of at most `maxLength` UTF-16 units. Trimmed unless `trim` is false. */
  string(maxLength: number, options: { minLength?: number; trim?: boolean } = {}): Validator<string> {
    const minLength = options.minLength ?? 0
    return (raw) => {
      if (typeof raw !== 'string' || raw.length > maxLength) return invalid
      const value = options.trim === false ? raw : raw.trim()
      return value.length >= minLength ? value : invalid
    }
  },

  oneOf<const T extends readonly (string | number | boolean)[]>(values: T): Validator<T[number]> {
    return (raw) => (values.includes(raw as T[number]) ? (raw as T[number]) : invalid)
  },

  array<T>(item: Validator<T>, maxLength: number): Validator<T[]> {
    return (raw) => {
      if (!Array.isArray(raw) || raw.length > maxLength) return invalid
      const out: T[] = []
      for (const element of raw as unknown[]) {
        const value = item(element)
        if (value === invalid) return invalid
        out.push(value)
      }
      return out
    }
  },

  /** Array of integers in [min, max], at most `maxLength` long. Fast path for point lists. */
  intArray(maxLength: number, min: number, max: number): Validator<number[]> {
    return (raw) => {
      if (!Array.isArray(raw) || raw.length > maxLength) return invalid
      const out: number[] = []
      for (const element of raw as unknown[]) {
        if (typeof element !== 'number' || !Number.isInteger(element) || element < min || element > max) return invalid
        out.push(element)
      }
      return out
    }
  },

  /** Plain object with exactly the declared fields validated; undeclared fields are dropped. */
  object<S extends Record<string, Validator<unknown>>>(shape: S): Validator<{ [K in keyof S]: Infer<S[K]> }> {
    const keys = Object.keys(shape)
    return (raw) => {
      if (!isPlainObject(raw)) return invalid
      const out: Record<string, unknown> = {}
      for (const key of keys) {
        const value = shape[key]!(Object.hasOwn(raw, key) ? raw[key] : undefined)
        if (value === invalid) return invalid
        out[key] = value
      }
      return out as { [K in keyof S]: Infer<S[K]> }
    }
  },

  optional<T>(inner: Validator<T>): Validator<T | undefined> {
    return (raw) => (raw === undefined || raw === null ? undefined : inner(raw))
  },
}
