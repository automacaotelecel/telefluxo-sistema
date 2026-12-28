import { memo } from 'react';
import './christmasDecor.css';

// Keep the original export names so Login and App need no edits.
const sparks = Array.from({ length: 48 }, (_, i) => {
  const a = (i * Math.PI) / 24;
  const r = (i % 2 ? 59 : 84) + ((i * 13) % 17);
  const x = Math.cos(a) * r;
  const y = Math.sin(a) * r;
  const start = 0.12 + ((i * 17) % 22) / 100;
  return {
    path: `M${x * start} ${y * start} Q${x * .66} ${y * .66} ${x} ${y + 12}`,
    x, y: y + 12, radius: 1 + (i % 3) * .42
  };
});

const Firework = memo(function Firework() {
  return (
    <svg viewBox="-110 -105 220 225" className="ny-burst" fill="currentColor" focusable="false">
      {sparks.map(({path,x,y,radius},i) => (
        <g key={i} opacity={i % 3 === 0 ? .55 : .92}>
          <path d={path} stroke="currentColor" strokeWidth={i % 2 ? .65 : .95}
            strokeDasharray={i % 3 ? '1.6 3.5' : '38 6 5 4'} strokeLinecap="round" fill="none"/>
          <circle cx={x} cy={y} r={radius}/>
        </g>
      ))}
      <path d="M0 -16 Q1 -1 13 0 Q1 1 0 16 Q-1 1 -13 0 Q-1 -1 0 -16"/>
    </svg>
  );
});

export const SantaHat = memo(function NewYearMark() {
  return (
    <span className="ny-mark" aria-hidden="true">
      <span className="ny-wish">Feliz 2027</span>
      <svg className="ny-stars" viewBox="0 0 40 36" fill="currentColor" focusable="false">
        <path d="M15 4Q16 19 29 20Q16 21 15 36Q14 21 1 20Q14 19 15 4M30 0Q31 8 38 9Q31 10 30 18Q29 10 22 9Q29 8 30 0M32 21Q33 26 37 27Q33 28 32 33Q31 28 27 27Q31 26 32 21"/>
      </svg>
    </span>
  );
});

export const LoginSnow = memo(function NewYearSky() {
  return (
    <div className="ny-sky" aria-hidden="true">
      <div className="ny-lights"><Firework/><Firework/><Firework/><Firework/></div>
      <svg className="ny-waves" viewBox="0 0 1600 300" preserveAspectRatio="none" focusable="false">
        {Array.from({length:18},(_,i)=><path key={i}
          d={`M-20 ${8+i*10} C390 ${420-i*7} 740 ${40+i*18} 1080 ${195+i*5} Q1350 ${315-i*4} 1620 ${45+i*8}`}
          stroke={i%7===0?'#ffdb92':'#b98046'} opacity={i%7===0?.62:.28}
          strokeWidth={i%7===0?1.2:.65} fill="none"/>)}
      </svg>
    </div>
  );
});
