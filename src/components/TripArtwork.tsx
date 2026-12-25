import { useId } from 'react';

type Props = { seed: string; className?: string };

/** Decorative travel illustrations. Each wallet keeps the same scene for a trip. */
export function TripArtwork({ seed, className }: Props) {
  const id = 'trip-art-' + useId().replace(/:/g, '');
  const scene = [...seed].reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0) % 3;
  const gradient = (name: string) => `url(#${id}-${name})`;
  return (
    <svg className={className} viewBox="0 0 640 320" fill="none" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-sky`} x1="320" y1="0" x2="320" y2="320" gradientUnits="userSpaceOnUse">
          <stop stopColor={scene === 0 ? '#7976B2' : scene === 1 ? '#A8B5C1' : '#C58D8C'} />
          <stop offset=".68" stopColor={scene === 0 ? '#F3B9AA' : scene === 1 ? '#E6D8C8' : '#F6D3AB'} />
          <stop offset="1" stopColor={scene === 0 ? '#F4D3B0' : scene === 1 ? '#BBC2BA' : '#D9A999'} />
        </linearGradient>
        <linearGradient id={`${id}-water`} x1="342" y1="158" x2="342" y2="320" gradientUnits="userSpaceOnUse">
          <stop stopColor="#B6C7CD" /><stop offset="1" stopColor="#466F85" />
        </linearGradient>
        <linearGradient id={`${id}-haze`} x1="313" y1="130" x2="313" y2="330" gradientUnits="userSpaceOnUse">
          <stop stopColor="#C1BCBF" /><stop offset="1" stopColor="#3D5865" />
        </linearGradient>
        <linearGradient id={`${id}-shade`} x1="320" y1="50" x2="320" y2="320" gradientUnits="userSpaceOnUse">
          <stop stopColor="#141723" stopOpacity=".04" /><stop offset=".4" stopColor="#141723" stopOpacity="0" />
          <stop offset="1" stopColor="#121923" stopOpacity=".8" />
        </linearGradient>
      </defs>
      <rect width="640" height="320" fill={gradient('sky')} />
      {scene === 0 ? (
        <>
          <circle cx="462" cy="79" r="37" fill="#FFF0CF" opacity=".92" />
          <path d="M0 148C77 141 109 155 160 147C209 139 254 143 302 151C384 165 486 143 640 155V320H0Z" fill={gradient('water')} />
          <path d="M349 151H553M369 157H532M390 164H506M369 172H530" stroke="#F9DFC0" strokeWidth="2" opacity=".55" />
          <path d="M0 157L34 151L54 162L82 155L111 172L142 166L182 190L210 183L248 207L292 213L327 237L384 253L433 279L503 302L556 320H0Z" fill="#51697A" />
          <path d="M0 176L41 172L76 188L101 182L131 211L180 219L204 244L252 251L289 275L346 291L393 320H0Z" fill="#344D61" />
          <path d="M230 224Q312 241 357 270T496 320" stroke="#D2BCA9" strokeWidth="7" opacity=".7" />
          <path d="M310 219Q367 226 398 239M370 256Q410 262 448 279M444 293L479 307" stroke="#DDE0D8" strokeWidth="2" strokeLinecap="round" opacity=".7" />
          <path d="M497 201L517 157L535 201H497Z" fill="#FAECDD" /><path d="M517 154V210" stroke="#3D5668" strokeWidth="2" />
          <path d="M491 204H540L530 211H501Z" fill="#3D5668" /><path d="M504 217H529" stroke="#D9DDD6" opacity=".6" />
          <g fill="#DFCBAD" stroke="#344D61" strokeWidth="1.5">
            <path d="M42 134H66V162H42Z" /><path d="M39 134L54 125L69 134" fill="#9F7270" />
            <path d="M72 143H92V168H72Z" /><path d="M69 143L82 135L95 143" fill="#B38A78" />
            <path d="M103 153H126V178H103Z" /><path d="M101 153L114 145L129 153" fill="#9F7270" />
          </g>
          <path d="M49 148V156M59 141V147M79 152V160M115 162V170" stroke="#6F7780" strokeWidth="3" />
          <g stroke="#666A82" strokeWidth="1.6" strokeLinecap="round">
            <path d="M335 74Q340 69 345 74Q350 69 355 74" /><path d="M362 91Q366 88 370 91Q374 88 378 91" />
          </g>
        </>
      ) : scene === 1 ? (
        <>
          <circle cx="474" cy="70" r="31" fill="#F7EBCE" />
          <path d="M0 181L85 86L150 138L218 64L285 136L354 80L415 129L482 86L562 156L640 100V320H0Z" fill="#A3AEB9" />
          <path d="M130 160L218 64L285 136L256 125L241 102L227 118L213 98L194 124L182 115Z" fill="#ECE9E2" />
          <path d="M32 146L85 86L131 124L100 113L89 106L77 121L67 116Z" fill="#E5E4E1" />
          <path d="M288 151L354 80L415 129L383 114L370 118L351 101L336 122L324 117Z" fill="#E2E3E1" />
          <path d="M0 185L93 158L161 195L253 149L323 191L399 136L492 183L549 157L640 192V320H0Z" fill="#788F99" />
          <path d="M0 218Q88 173 190 227T359 205Q437 169 516 207T640 199V320H0Z" fill={gradient('haze')} />
          <path d="M0 268Q124 238 234 260Q330 271 398 251L640 260V320H0Z" fill="#2E5761" />
          <path d="M345 237Q304 250 331 264Q367 277 288 293Q270 297 259 320H377Q411 288 379 272Q341 255 390 244Z" fill="#9CBBC0" opacity=".85" />
          <path d="M351 252L362 254M325 284L349 280M289 308L317 305" stroke="#E1D9CA" strokeLinecap="round" opacity=".65" />
          <g fill="#284C55">
            {[33, 59, 83, 110, 142, 502, 531, 563, 592, 617].map((x, i) => <path key={x} d={`M${x} ${208 + (i % 3) * 9}l-15 34h10l-18 25h17v23h12v-23h17l-18-25h10Z`} />)}
          </g>
          <path d="M426 91Q431 87 436 91Q441 87 446 91M452 108Q456 105 460 108Q464 105 468 108" stroke="#647781" strokeWidth="1.5" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx="478" cy="79" r="40" fill="#F7E5BD" />
          <path d="M0 163L66 130L111 148L173 114L233 138L297 102L356 129L423 107L497 134L562 114L640 144V320H0Z" fill="#B78D8A" />
          <path d="M0 193L88 162L175 174L260 144L370 156L446 141L534 171L640 153V320H0Z" fill="#876F7D" />
          <path d="M0 236L640 218V320H0Z" fill="#6C6375" />
          <g stroke="#725E6B" strokeWidth="2">
            <path d="M3 145H74V255H3Z" fill="#E3B792" /><path d="M0 145L38 125L80 145Z" fill="#B07870" />
            <path d="M77 169H145V268H77Z" fill="#D5A78D" /><path d="M73 169L112 149L151 169Z" fill="#9E6C6C" />
            <path d="M508 140H568V252H508Z" fill="#DBB694" /><path d="M504 140L538 122L573 140Z" fill="#A17470" />
            <path d="M570 165H640V274H570Z" fill="#BD968F" /><path d="M566 165L604 144L644 165Z" fill="#886A73" />
            <path d="M420 157H473V246H420Z" fill="#CBADA0" /><path d="M416 157L446 139L477 157Z" fill="#9E777B" />
          </g>
          <g fill="#6B6472">
            {[17, 40, 88, 113, 520, 545, 583, 610, 431, 452].map((x, i) => <g key={x}><path d={`M${x} ${166 + (i % 2) * 17}h10v17h-10Z`} /><path d={`M${x} ${196 + (i % 2) * 17}h10v17h-10Z`} /></g>)}
          </g>
          <g fill="#EED5AA" opacity=".75"><path d="M41 166H49V180H41Z" /><path d="M545 196H553V210H545Z" /><path d="M610 213H618V227H610Z" /></g>
          <path d="M184 320L278 210H338L435 320" fill="#9B8791" /><path d="M227 320L295 212M382 320L322 212" stroke="#C5ADA8" strokeWidth="2" />
          <path d="M247 320L302 213M361 320L316 213" stroke="#645F71" strokeWidth="2" />
          <path d="M260 320L308 213" stroke="#D0B9AF" strokeDasharray="5 10" opacity=".55" />
          <path d="M236 196Q303 212 379 196" stroke="#625B70" strokeWidth="1.5" /><path d="M306 195V214" stroke="#625B70" strokeWidth="1.5" />
          <g transform="translate(282 223)">
            <rect x="0" y="0" width="51" height="62" rx="8" fill="#D7AF61" stroke="#6A6170" strokeWidth="2" />
            <path d="M5 10H46V34H5Z" fill="#6D7C86" /><path d="M24 10V34" stroke="#CDBA9C" strokeWidth="2" />
            <path d="M7 43H44M9 49H42" stroke="#9F7C53" strokeWidth="2" /><circle cx="10" cy="56" r="3" fill="#EDD8AB" /><circle cx="41" cy="56" r="3" fill="#EDD8AB" />
            <path d="M7 62V67M44 62V67" stroke="#554F62" strokeWidth="4" />
          </g>
          <path d="M144 114Q149 109 154 114Q159 109 164 114M170 100Q174 96 178 100Q182 96 186 100" stroke="#806E7A" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
      <rect width="640" height="320" fill={gradient('shade')} />
    </svg>
  );
}
