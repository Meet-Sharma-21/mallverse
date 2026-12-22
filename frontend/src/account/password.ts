// Match Credentials.check_strength. The API makes the final weak-password decision.
export function registrationPassword(value: string, email: string) {
  const password = value.normalize('NFC')
  const length = Array.from(password).length
  const tooLong = length > 128 || Array.from(value).length > 128
  const checks = {
    '8–128 characters': length >= 8 && !tooLong,
    Uppercase: /\p{Lu}/u.test(password),
    Lowercase: /\p{Ll}/u.test(password),
    Digit: /\p{Nd}/u.test(password),
    'Special character': /[\p{P}\p{S}]/u.test(password),
  }
  const missing = Object.entries(checks).filter(([, met]) => !met).map(([label]) => label)
  const local = email.trim().toLowerCase().split('@')[0]
  const folded = password.toLowerCase()
  const compact = folded.replace(/[^\p{L}\p{N}]/gu, '')
  let error = ''
  if (tooLong) error = 'Use at most 128 characters.'
  else if (missing.length) error = 'Still needed — ' + missing.join(', ') + '.'
  else if ((local.length >= 5 && folded.includes(local)) ||
    (email.includes('@') && folded.includes(email.trim().toLowerCase()))) {
    error = 'Choose a password unrelated to your email address.'
  } else if (/^(.{1,16})\1+$/u.test(folded.trim()) ||
    /^(?:password|letmein|mallverse|qwerty|welcome|admin|iloveyou|1234567890?)+[0-9]*$/.test(compact)) {
    error = 'Avoid common passwords and repeated sequences.'
  }

  let suggestion = 'Use a unique password. You can paste one from a password manager.'
  if (tooLong || !missing.length && error) suggestion = error
  else if (length && !checks['Special character']) suggestion = 'Add a symbol such as !, # or %. Spaces don’t count as symbols.'
  else if (length && length < 16) suggestion = 'Aim for 16 or more characters with a phrase unique to MallVerse.'
  else if (length) suggestion = 'Keep this password unique. Save it in your password manager.'
  return { checks, error, suggestion }
}
