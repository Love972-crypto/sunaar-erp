import { compactRs } from '../../utils/numberFormat.js';

/* Static rupee display. No count-up — figures must not animate. */
export const AnimatedRupee = ({
    value,
    animateValue: _animateValue = true,
    duration: _duration,
    className,
    title,
    style,
}) => {
    const target = Number(value) || 0;
    return (
        <span
            className={className}
            title={title}
            style={{
                display: 'inline-block',
                fontVariantNumeric: 'tabular-nums',
                ...style,
            }}
        >
            {compactRs(target)}
        </span>
    );
};

export default AnimatedRupee;
