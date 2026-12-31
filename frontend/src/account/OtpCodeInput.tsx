import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { normalizeOtpInput, OTP_LENGTH } from './otp'

export function OtpCodeInput({
  id,
  value,
  disabled,
  invalid,
  describedBy,
  label = '6-digit verification code',
  onChange,
}: {
  id: string
  value: string
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
  label?: string
  onChange: (next: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const [caret, setCaret] = useState(0)

  function syncCaret(element: HTMLInputElement | null, nextLength = element?.value.length ?? 0) {
    if (!element) return
    const pos = element.selectionStart ?? nextLength
    setCaret(Math.min(Math.max(pos, 0), OTP_LENGTH - 1))
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    if (disabled) return
    event.preventDefault()
    const pasted = event.clipboardData.getData('text')
    const normalized = normalizeOtpInput(pasted)
    if (!normalized) return
    onChange(normalized)
    requestAnimationFrame(() => {
      const target = inputRef.current
      if (!target) return
      const end = normalized.length
      target.setSelectionRange(end, end)
      setCaret(Math.min(end, OTP_LENGTH - 1))
    })
  }

  function handleKeyUp(event: KeyboardEvent<HTMLInputElement>) {
    syncCaret(event.currentTarget)
  }

  const activeIndex = focused
    ? Math.min(value.length < OTP_LENGTH ? value.length : OTP_LENGTH - 1, Math.max(caret, 0))
    : -1

  return (
    <div
      className="otp-field"
      data-focused={focused}
      data-invalid={invalid || false}
      data-disabled={disabled || false}
    >
      <label htmlFor={id} className="auth-sr-only">
        {label}
      </label>
      <div className="otp-slots" aria-hidden="true">
        {Array.from({ length: OTP_LENGTH }, (_, index) => {
          const digit = value[index] ?? ''
          const active = focused && (
            index === activeIndex ||
            (value.length === OTP_LENGTH && index === OTP_LENGTH - 1)
          )
          return (
            <span
              key={index}
              className="otp-slot"
              data-filled={digit !== ''}
              data-active={active}
            >
              {digit ? (
                <span className="otp-digit" key={`${index}-${digit}`}>{digit}</span>
              ) : active ? (
                <span className="otp-caret" />
              ) : null}
            </span>
          )
        })}
      </div>
      <input
        ref={inputRef}
        id={id}
        name="otp"
        className="otp-native-input"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={OTP_LENGTH}
        value={value}
        readOnly={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        enterKeyHint="done"
        onFocus={event => {
          setFocused(true)
          const end = event.currentTarget.value.length
          event.currentTarget.setSelectionRange(end, end)
          syncCaret(event.currentTarget, end)
        }}
        onBlur={() => setFocused(false)}
        onKeyUp={handleKeyUp}
        onClick={event => syncCaret(event.currentTarget)}
        onPaste={handlePaste}
        onChange={event => {
          const normalized = normalizeOtpInput(event.currentTarget.value)
          onChange(normalized)
          requestAnimationFrame(() => syncCaret(inputRef.current, normalized.length))
        }}
      />
    </div>
  )
}
