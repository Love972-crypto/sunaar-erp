import { useRef } from 'react';

export const OtpInput = ({ value, onChange, length = 6 }) => {
    const refs = useRef([]);
    const chars = Array.from({ length }, (_, i) => value[i] || '');

    const setAt = (i, ch) => {
        const next = [...chars];
        next[i] = ch;
        onChange(next.join('').slice(0, length));
    };

    const handle = (i) => (e) => {
        const raw = e.target.value.replace(/\D/g, '');
        if (!raw) { setAt(i, ''); return; }
        if (raw.length > 1) {
            const arr = raw.slice(0, length - i).split('');
            const out = [...chars];
            arr.forEach((c, k) => { out[i + k] = c; });
            onChange(out.join('').slice(0, length));
            const nextIdx = Math.min(i + arr.length, length - 1);
            refs.current[nextIdx]?.focus();
            return;
        }
        setAt(i, raw);
        if (i < length - 1) refs.current[i + 1]?.focus();
    };

    const handleKey = (i) => (e) => {
        if (e.key === 'Backspace' && !chars[i] && i > 0) refs.current[i - 1]?.focus();
        if (e.key === 'ArrowLeft'  && i > 0)            refs.current[i - 1]?.focus();
        if (e.key === 'ArrowRight' && i < length - 1)   refs.current[i + 1]?.focus();
    };

    const handlePaste = (e) => {
        const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, length);
        if (!text) return;
        e.preventDefault();
        onChange(text);
        refs.current[Math.min(text.length, length - 1)]?.focus();
    };

    return (
        <div className="otp-row" onPaste={handlePaste}>
            {chars.map((c, i) => (
                <input
                    key={i}
                    ref={(el) => (refs.current[i] = el)}
                    className="otp-cell"
                    inputMode="numeric"
                    maxLength={length}
                    value={c}
                    onChange={handle(i)}
                    onKeyDown={handleKey(i)}
                    aria-label={`Digit ${i + 1} of ${length}`}
                />
            ))}
        </div>
    );
};
