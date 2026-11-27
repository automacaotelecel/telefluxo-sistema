import { Snowflake } from 'lucide-react';
import './christmasDecor.css';

export function SantaHat() {
  return <span aria-hidden="true" className="tf-santa-hat"><i /></span>;
}

export function LoginSnow() {
  return (
    <div aria-hidden="true" className="tf-login-snow">
      {Array.from({ length: 42 }, (_, i) => (
        <span key={i} style={{
          left: `${(i * 37 + 3) % 100}%`,
          top: `${(i * 43 + 9) % 100}%`,
          opacity: 0.30 + (i % 5) * 0.09,
          animationDuration: `${12 + i % 11}s`,
          animationDelay: `-${((i * 47) % 101) / 100 * (12 + i % 11)}s`,
        }}>
          <Snowflake size={10 + (i * 7) % 14 + i % 4} strokeWidth={1.6} />
        </span>
      ))}
    </div>
  );
}
