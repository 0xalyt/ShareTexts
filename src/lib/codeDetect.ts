/**
 * codeDetect — honest code detection, a small real tokenizer, and the
 * language identity registry behind the room's code bubbles.
 *
 * Honesty rules:
 *   - A language badge is a CLAIM. It only appears when one language's
 *     signature score clears both an absolute floor and a margin over the
 *     runner-up — shape alone never earns a logo. Ambiguous content renders
 *     as plain code with a generic glyph, never a guessed language.
 *   - Highlighting is paint, never transformation: the original string is
 *     sliced into classified spans, so copy always yields the exact bytes.
 *   - Logos are the genuine simple-icons paths (CC0), compressed here as
 *     path data only — no network fetch, no attribution runtime cost.
 */

export interface CodeLanguage {
  id: string;
  name: string;
  /** simple-icons path data (viewBox 0 0 24 24) — the real logo. */
  logoPath: string | null;
  /** Brand color; pure-black logos would vanish on the dark surface, so
   *  those render in the surface's neutral ink instead. */
  logoColor: string | null;
  keywords: ReadonlySet<string>;
  lineComment: string | null;
  blockComment: [string, string] | null;
  hashComments: boolean;
}

const cLike = "//";
const cBlock: [string, string] = ["/*", "*/"];

const LANGUAGES: Record<string, CodeLanguage> = {
  python: {
    id: 'python', name: 'Python', logoPath: null, logoColor: null,
    keywords: new Set(('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None self print len range str int float list dict set tuple type isinstance open enumerate zip').split(' ')),
    lineComment: null, blockComment: null, hashComments: true,
  },
  javascript: {
    id: 'javascript', name: 'JavaScript', logoPath: null, logoColor: null,
    keywords: new Set(('async await break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new of return static super switch this throw try typeof var void while with yield true false null undefined console document window').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  typescript: {
    id: 'typescript', name: 'TypeScript', logoPath: null, logoColor: null,
    keywords: new Set(('abstract any as async await boolean break case catch class const continue declare default delete do else enum export extends finally for function if implements import in infer instanceof interface keyof let namespace never new number of private protected public readonly return static string super switch symbol this throw try type typeof undefined unknown var void while with yield true false null console').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  java: {
    id: 'java', name: 'Java', logoPath: null, logoColor: null,
    keywords: new Set(('abstract boolean break byte case catch char class continue default do double else enum extends final finally float for if implements import instanceof int interface long new package private protected public return short static super switch synchronized this throw throws transient try void volatile while true false null System String').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  c: {
    id: 'c', name: 'C', logoPath: null, logoColor: null,
    keywords: new Set(('auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while printf malloc free NULL').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  cpp: {
    id: 'cpp', name: 'C++', logoPath: null, logoColor: null,
    keywords: new Set(('auto break case catch char class const constexpr continue default delete do double else enum explicit extern float for friend goto if inline int long mutable namespace new nullptr operator private protected public register return short signed sizeof static struct switch template this throw typedef union unsigned using virtual void volatile while std cout cin endl string vector').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  rust: {
    id: 'rust', name: 'Rust', logoPath: null, logoColor: null,
    keywords: new Set(('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while println vec format').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  go: {
    id: 'go', name: 'Go', logoPath: null, logoColor: null,
    keywords: new Set(('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var fmt nil true false error string int byte rune').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  ruby: {
    id: 'ruby', name: 'Ruby', logoPath: null, logoColor: null,
    keywords: new Set(('alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield puts require attr_accessor').split(' ')),
    lineComment: null, blockComment: null, hashComments: true,
  },
  php: {
    id: 'php', name: 'PHP', logoPath: null, logoColor: null,
    keywords: new Set(('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include instanceof insteadof interface isset list match namespace new or print private protected public readonly require return static switch throw trait try unset use var while xor yield true false null').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: true,
  },
  swift: {
    id: 'swift', name: 'Swift', logoPath: null, logoColor: null,
    keywords: new Set(('associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private precedencegroup protocol public rethrows return static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat switch where while true false nil self Self print').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  kotlin: {
    id: 'kotlin', name: 'Kotlin', logoPath: null, logoColor: null,
    keywords: new Set(('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by companion data init println').split(' ')),
    lineComment: cLike, blockComment: cBlock, hashComments: false,
  },
  bash: {
    id: 'bash', name: 'Shell', logoPath: null, logoColor: null,
    keywords: new Set(('if then else elif fi for while until do done case esac function in echo cd ls pwd export local return exit source alias grep sed awk cat chmod sudo').split(' ')),
    lineComment: null, blockComment: null, hashComments: true,
  },
  html: {
    id: 'html', name: 'HTML', logoPath: null, logoColor: null,
    keywords: new Set(('html head body div span script style link meta title p a ul ol li table tr td th form input button img video audio section article header footer nav main aside h1 h2 h3 h4 h5 h6').split(' ')),
    lineComment: null, blockComment: ['<!--', '-->'], hashComments: false,
  },
  css: {
    id: 'css', name: 'CSS', logoPath: null, logoColor: null,
    keywords: new Set(('color background margin padding border display flex grid position absolute relative fixed width height font text-align justify-content align-items top left right bottom z-index opacity transition transform animation media import keyframes root var').split(' ')),
    lineComment: null, blockComment: cBlock, hashComments: false,
  },
  sql: {
    id: 'sql', name: 'SQL', logoPath: null, logoColor: null,
    keywords: new Set(('select from where insert into values update set delete create table drop alter index view join inner left right outer on group by order having limit offset as and or not null distinct union all exists between like in is primary key foreign references constraint default unique check cascade int integer varchar text boolean date timestamp select').split(' ')),
    lineComment: '--', blockComment: cBlock, hashComments: false,
  },
  json: {
    id: 'json', name: 'JSON', logoPath: null, logoColor: null,
    keywords: new Set(['true', 'false', 'null']),
    lineComment: null, blockComment: null, hashComments: false,
  },
};

// ── Real logos (simple-icons, CC0) ─────────────────────────────────────────
const LOGOS: Record<string, { color: string; path: string }> = {
  bash: { color: '#4EAA25', path: 'M21.038,4.9l-7.577-4.498C13.009,0.134,12.505,0,12,0c-0.505,0-1.009,0.134-1.462,0.403L2.961,4.9 C2.057,5.437,1.5,6.429,1.5,7.503v8.995c0,1.073,0.557,2.066,1.462,2.603l7.577,4.497C10.991,23.866,11.495,24,12,24 c0.505,0,1.009-0.134,1.461-0.402l7.577-4.497c0.904-0.537,1.462-1.529,1.462-2.603V7.503C22.5,6.429,21.943,5.437,21.038,4.9z M15.17,18.946l0.013,0.646c0.001,0.078-0.05,0.167-0.111,0.198l-0.383,0.22c-0.061,0.031-0.111-0.007-0.112-0.085L14.57,19.29 c-0.328,0.136-0.66,0.169-0.872,0.084c-0.04-0.016-0.057-0.075-0.041-0.142l0.139-0.584c0.011-0.046,0.036-0.092,0.069-0.121 c0.012-0.011,0.024-0.02,0.036-0.026c0.022-0.011,0.043-0.014,0.062-0.006c0.229,0.077,0.521,0.041,0.802-0.101 c0.357-0.181,0.596-0.545,0.592-0.907c-0.003-0.328-0.181-0.465-0.613-0.468c-0.55,0.001-1.064-0.107-1.072-0.917 c-0.007-0.667,0.34-1.361,0.889-1.8l-0.007-0.652c-0.001-0.08,0.048-0.168,0.111-0.2l0.37-0.236 c0.061-0.031,0.111,0.007,0.112,0.087l0.006,0.653c0.273-0.109,0.511-0.138,0.726-0.088c0.047,0.012,0.067,0.076,0.048,0.151 l-0.144,0.578c-0.011,0.044-0.036,0.088-0.065,0.116c-0.012,0.012-0.025,0.021-0.038,0.028c-0.019,0.01-0.038,0.013-0.057,0.009 c-0.098-0.022-0.332-0.073-0.699,0.113c-0.385,0.195-0.52,0.53-0.517,0.778c0.003,0.297,0.155,0.387,0.681,0.396 c0.7,0.012,1.003,0.318,1.01,1.023C16.105,17.747,15.736,18.491,15.17,18.946z M19.143,17.859c0,0.06-0.008,0.116-0.058,0.145 l-1.916,1.164c-0.05,0.029-0.09,0.004-0.09-0.056v-0.494c0-0.06,0.037-0.093,0.087-0.122l1.887-1.129 c0.05-0.029,0.09-0.004,0.09,0.056V17.859z M20.459,6.797l-7.168,4.427c-0.894,0.523-1.553,1.109-1.553,2.187v8.833 c0,0.645,0.26,1.063,0.66,1.184c-0.131,0.023-0.264,0.039-0.398,0.039c-0.42,0-0.833-0.114-1.197-0.33L3.226,18.64 c-0.741-0.44-1.201-1.261-1.201-2.142V7.503c0-0.881,0.46-1.702,1.201-2.142l7.577-4.498c0.363-0.216,0.777-0.33,1.197-0.33 c0.419,0,0.833,0.114,1.197,0.33l7.577,4.498c0.624,0.371,1.046,1.013,1.164,1.732C21.686,6.557,21.12,6.411,20.459,6.797z' },
  c: { color: '#A8B9CC', path: 'M16.5921 9.1962s-.354-3.298-3.627-3.39c-3.2741-.09-4.9552 2.474-4.9552 6.14 0 3.6651 1.858 6.5972 5.0451 6.5972 3.184 0 3.5381-3.665 3.5381-3.665l6.1041.365s.36 3.31-2.196 5.836c-2.552 2.5241-5.6901 2.9371-7.8762 2.9201-2.19-.017-5.2261.034-8.1602-2.97-2.938-3.0101-3.436-5.9302-3.436-8.8002 0-2.8701.556-6.6702 4.047-9.5502C7.444.72 9.849 0 12.254 0c10.0422 0 10.7172 9.2602 10.7172 9.2602z' },
  cpp: { color: '#00599C', path: 'M22.394 6c-.167-.29-.398-.543-.652-.69L12.926.22c-.509-.294-1.34-.294-1.848 0L2.26 5.31c-.508.293-.923 1.013-.923 1.6v10.18c0 .294.104.62.271.91.167.29.398.543.652.69l8.816 5.09c.508.293 1.34.293 1.848 0l8.816-5.09c.254-.147.485-.4.652-.69.167-.29.27-.616.27-.91V6.91c.003-.294-.1-.62-.268-.91zM12 19.11c-3.92 0-7.109-3.19-7.109-7.11 0-3.92 3.19-7.11 7.11-7.11a7.133 7.133 0 016.156 3.553l-3.076 1.78a3.567 3.567 0 00-3.08-1.78A3.56 3.56 0 008.444 12 3.56 3.56 0 0012 15.555a3.57 3.57 0 003.08-1.778l3.078 1.78A7.135 7.135 0 0112 19.11zm7.11-6.715h-.79v.79h-.79v-.79h-.79v-.79h.79v-.79h.79v.79h.79zm2.962 0h-.79v.79h-.79v-.79h-.79v-.79h.79v-.79h.79v.79h.79z' },
  css: { color: '#663399', path: 'M0 0v20.16A3.84 3.84 0 0 0 3.84 24h16.32A3.84 3.84 0 0 0 24 20.16V3.84A3.84 3.84 0 0 0 20.16 0Zm14.256 13.08c1.56 0 2.28 1.08 2.304 2.64h-1.608c.024-.288-.048-.6-.144-.84-.096-.192-.288-.264-.552-.264-.456 0-.696.264-.696.84-.024.576.288.888.768 1.08.72.288 1.608.744 1.92 1.296q.432.648.432 1.656c0 1.608-.912 2.592-2.496 2.592-1.656 0-2.4-1.032-2.424-2.688h1.68c0 .792.264 1.176.792 1.176.264 0 .456-.072.552-.24.192-.312.24-1.176-.048-1.512-.312-.408-.912-.6-1.32-.816q-.828-.396-1.224-.936c-.24-.36-.36-.888-.36-1.536 0-1.44.936-2.472 2.424-2.448m5.4 0c1.584 0 2.304 1.08 2.328 2.64h-1.608c0-.288-.048-.6-.168-.84-.096-.192-.264-.264-.528-.264-.48 0-.72.264-.72.84s.288.888.792 1.08c.696.288 1.608.744 1.92 1.296.264.432.408.984.408 1.656.024 1.608-.888 2.592-2.472 2.592-1.68 0-2.424-1.056-2.448-2.688h1.68c0 .744.264 1.176.792 1.176.264 0 .456-.072.552-.24.216-.312.264-1.176-.048-1.512-.288-.408-.888-.6-1.32-.816-.552-.264-.96-.576-1.2-.936s-.36-.888-.36-1.536c-.024-1.44.912-2.472 2.4-2.448m-11.031.018c.711-.006 1.419.198 1.839.63.432.432.672 1.128.648 1.992H9.336c.024-.456-.096-.792-.432-.96-.312-.144-.768-.048-.888.24-.12.264-.192.576-.168.864v3.504c0 .744.264 1.128.768 1.128a.65.65 0 0 0 .552-.264c.168-.24.192-.552.168-.84h1.776c.096 1.632-.984 2.712-2.568 2.688-1.536 0-2.496-.864-2.472-2.472v-4.032c0-.816.24-1.44.696-1.848.432-.408 1.146-.624 1.857-.63' },
  go: { color: '#00ADD8', path: 'M1.811 10.231c-.047 0-.058-.023-.035-.059l.246-.315c.023-.035.081-.058.128-.058h4.172c.046 0 .058.035.035.07l-.199.303c-.023.036-.082.07-.117.07zM.047 11.306c-.047 0-.059-.023-.035-.058l.245-.316c.023-.035.082-.058.129-.058h5.328c.047 0 .07.035.058.07l-.093.28c-.012.047-.058.07-.105.07zm2.828 1.075c-.047 0-.059-.035-.035-.07l.163-.292c.023-.035.07-.07.117-.07h2.337c.047 0 .07.035.07.082l-.023.28c0 .047-.047.082-.082.082zm12.129-2.36c-.736.187-1.239.327-1.963.514-.176.046-.187.058-.34-.117-.174-.199-.303-.327-.548-.444-.737-.362-1.45-.257-2.115.175-.795.514-1.204 1.274-1.192 2.22.011.935.654 1.706 1.577 1.835.795.105 1.46-.175 1.987-.77.105-.13.198-.27.315-.434H10.47c-.245 0-.304-.152-.222-.35.152-.362.432-.97.596-1.274a.315.315 0 01.292-.187h4.253c-.023.316-.023.631-.07.947a4.983 4.983 0 01-.958 2.29c-.841 1.11-1.94 1.8-3.33 1.986-1.145.152-2.209-.07-3.143-.77-.865-.655-1.356-1.52-1.484-2.595-.152-1.274.222-2.419.993-3.424.83-1.086 1.928-1.776 3.272-2.02 1.098-.2 2.15-.07 3.096.571.62.41 1.063.97 1.356 1.648.07.105.023.164-.117.2m3.868 6.461c-1.064-.024-2.034-.328-2.852-1.029a3.665 3.665 0 01-1.262-2.255c-.21-1.32.152-2.489.947-3.529.853-1.122 1.881-1.706 3.272-1.95 1.192-.21 2.314-.095 3.33.595.923.63 1.496 1.484 1.648 2.605.198 1.578-.257 2.863-1.344 3.962-.771.783-1.718 1.273-2.805 1.495-.315.06-.63.07-.934.106zm2.78-4.72c-.011-.153-.011-.27-.034-.387-.21-1.157-1.274-1.81-2.384-1.554-1.087.245-1.788.935-2.045 2.033-.21.912.234 1.835 1.075 2.21.643.28 1.285.244 1.905-.07.923-.48 1.425-1.228 1.484-2.233z' },
  html: { color: '#E34F26', path: 'M1.5 0h21l-1.91 21.563L11.977 24l-8.564-2.438L1.5 0zm7.031 9.75l-.232-2.718 10.059.003.23-2.622L5.412 4.41l.698 8.01h9.126l-.326 3.426-2.91.804-2.955-.81-.188-2.11H6.248l.33 4.171L12 19.351l5.379-1.443.744-8.157H8.531z' },
  javascript: { color: '#F7DF1E', path: 'M0 0h24v24H0V0zm22.034 18.276c-.175-1.095-.888-2.015-3.003-2.873-.736-.345-1.554-.585-1.797-1.14-.091-.33-.105-.51-.046-.705.15-.646.915-.84 1.515-.66.39.12.75.42.976.9 1.034-.676 1.034-.676 1.755-1.125-.27-.42-.404-.601-.586-.78-.63-.705-1.469-1.065-2.834-1.034l-.705.089c-.676.165-1.32.525-1.71 1.005-1.14 1.291-.811 3.541.569 4.471 1.365 1.02 3.361 1.244 3.616 2.205.24 1.17-.87 1.545-1.966 1.41-.811-.18-1.26-.586-1.755-1.336l-1.83 1.051c.21.48.45.689.81 1.109 1.74 1.756 6.09 1.666 6.871-1.004.029-.09.24-.705.074-1.65l.046.067zm-8.983-7.245h-2.248c0 1.938-.009 3.864-.009 5.805 0 1.232.063 2.363-.138 2.711-.33.689-1.18.601-1.566.48-.396-.196-.597-.466-.83-.855-.063-.105-.11-.196-.127-.196l-1.825 1.125c.305.63.75 1.172 1.324 1.517.855.51 2.004.675 3.207.405.783-.226 1.458-.691 1.811-1.411.51-.93.402-2.07.397-3.346.012-2.054 0-4.109 0-6.179l.004-.056z' },
  kotlin: { color: '#7F52FF', path: 'M24 24H0V0h24L12 12Z' },
  java: { color: '#000000', path: 'M11.915 0 11.7.215C9.515 2.4 7.47 6.39 6.046 10.483c-1.064 1.024-3.633 2.81-3.711 3.551-.093.87 1.746 2.611 1.55 3.235-.198.625-1.304 1.408-1.014 1.939.1.188.823.011 1.277-.491a13.389 13.389 0 0 0-.017 2.14c.076.906.27 1.668.643 2.232.372.563.956.911 1.667.911.397 0 .727-.114 1.024-.264.298-.149.571-.33.91-.5.68-.34 1.634-.666 3.53-.604 1.903.062 2.872.39 3.559.704.687.314 1.15.664 1.925.664.767 0 1.395-.336 1.807-.9.412-.563.631-1.33.72-2.24.06-.623.055-1.32 0-2.066.454.45 1.117.604 1.213.424.29-.53-.816-1.314-1.013-1.937-.198-.624 1.642-2.366 1.549-3.236-.08-.748-2.707-2.568-3.748-3.586C16.428 6.374 14.308 2.394 12.13.215zm.175 6.038a2.95 2.95 0 0 1 2.943 2.942 2.95 2.95 0 0 1-2.943 2.943A2.95 2.95 0 0 1 9.148 8.98a2.95 2.95 0 0 1 2.942-2.942zM8.685 7.983a3.515 3.515 0 0 0-.145.997c0 1.951 1.6 3.55 3.55 3.55 1.95 0 3.55-1.598 3.55-3.55 0-.329-.046-.648-.132-.951.334.095.64.208.915.336a42.699 42.699 0 0 1 2.042 5.829c.678 2.545 1.01 4.92.846 6.607-.082.844-.29 1.51-.606 1.94-.315.431-.713.651-1.315.651-.593 0-.932-.27-1.673-.61-.741-.338-1.825-.694-3.792-.758-1.974-.064-3.073.293-3.821.669-.375.188-.659.373-.911.5s-.466.2-.752.2c-.53 0-.876-.209-1.16-.64-.285-.43-.474-1.101-.545-1.948-.141-1.693.176-4.069.823-6.614a43.155 43.155 0 0 1 1.934-5.783c.348-.167.749-.31 1.192-.425zm-3.382 4.362a.216.216 0 0 1 .13.031c-.166.56-.323 1.116-.463 1.665a33.849 33.849 0 0 0-.547 2.555 3.9 3.9 0 0 0-.2-.39c-.58-1.012-.914-1.642-1.16-2.08.315-.24 1.679-1.755 2.24-1.781zm13.394.01c.562.027 1.926 1.543 2.24 1.783-.246.438-.58 1.068-1.16 2.08a4.428 4.428 0 0 0-.163.309 32.354 32.354 0 0 0-.562-2.49 40.579 40.579 0 0 0-.482-1.652.216.216 0 0 1 .127-.03z' },
  php: { color: '#777BB4', path: 'M7.01 10.207h-.944l-.515 2.648h.838c.556 0 .97-.105 1.242-.314.272-.21.455-.559.55-1.049.092-.47.05-.802-.124-.995-.175-.193-.523-.29-1.047-.29zM12 5.688C5.373 5.688 0 8.514 0 12s5.373 6.313 12 6.313S24 15.486 24 12c0-3.486-5.373-6.312-12-6.312zm-3.26 7.451c-.261.25-.575.438-.917.551-.336.108-.765.164-1.285.164H5.357l-.327 1.681H3.652l1.23-6.326h2.65c.797 0 1.378.209 1.744.628.366.418.476 1.002.33 1.752a2.836 2.836 0 0 1-.305.847c-.143.255-.33.49-.561.703zm4.024.715l.543-2.799c.063-.318.039-.536-.068-.651-.107-.116-.336-.174-.687-.174H11.46l-.704 3.625H9.388l1.23-6.327h1.367l-.327 1.682h1.218c.767 0 1.295.134 1.586.401s.378.7.263 1.299l-.572 2.944h-1.389zm7.597-2.265a2.782 2.782 0 0 1-.305.847c-.143.255-.33.49-.561.703a2.44 2.44 0 0 1-.917.551c-.336.108-.765.164-1.286.164h-1.18l-.327 1.682h-1.378l1.23-6.326h2.649c.797 0 1.378.209 1.744.628.366.417.477 1.001.331 1.751zM17.766 10.207h-.943l-.516 2.648h.838c.557 0 .971-.105 1.242-.314.272-.21.455-.559.551-1.049.092-.47.049-.802-.125-.995s-.524-.29-1.047-.29z' },
  python: { color: '#3776AB', path: 'M14.25.18l.9.2.73.26.59.3.45.32.34.34.25.34.16.33.1.3.04.26.02.2-.01.13V8.5l-.05.63-.13.55-.21.46-.26.38-.3.31-.33.25-.35.19-.35.14-.33.1-.3.07-.26.04-.21.02H8.77l-.69.05-.59.14-.5.22-.41.27-.33.32-.27.35-.2.36-.15.37-.1.35-.07.32-.04.27-.02.21v3.06H3.17l-.21-.03-.28-.07-.32-.12-.35-.18-.36-.26-.36-.36-.35-.46-.32-.59-.28-.73-.21-.88-.14-1.05-.05-1.23.06-1.22.16-1.04.24-.87.32-.71.36-.57.4-.44.42-.33.42-.24.4-.16.36-.1.32-.05.24-.01h.16l.06.01h8.16v-.83H6.18l-.01-2.75-.02-.37.05-.34.11-.31.17-.28.25-.26.31-.23.38-.2.44-.18.51-.15.58-.12.64-.1.71-.06.77-.04.84-.02 1.27.05zm-6.3 1.98l-.23.33-.08.41.08.41.23.34.33.22.41.09.41-.09.33-.22.23-.34.08-.41-.08-.41-.23-.33-.33-.22-.41-.09-.41.09zm13.09 3.95l.28.06.32.12.35.18.36.27.36.35.35.47.32.59.28.73.21.88.14 1.04.05 1.23-.06 1.23-.16 1.04-.24.86-.32.71-.36.57-.4.45-.42.33-.42.24-.4.16-.36.09-.32.05-.24.02-.16-.01h-8.22v.82h5.84l.01 2.76.02.36-.05.34-.11.31-.17.29-.25.25-.31.24-.38.2-.44.17-.51.15-.58.13-.64.09-.71.07-.77.04-.84.01-1.27-.04-1.07-.14-.9-.2-.73-.25-.59-.3-.45-.33-.34-.34-.25-.34-.16-.33-.1-.3-.04-.25-.02-.2.01-.13v-5.34l.05-.64.13-.54.21-.46.26-.38.3-.32.33-.24.35-.2.35-.14.33-.1.3-.06.26-.04.21-.02.13-.01h5.84l.69-.05.59-.14.5-.21.41-.28.33-.32.27-.35.2-.36.15-.36.1-.35.07-.32.04-.28.02-.21V6.07h2.09l.14.01zm-6.47 14.25l-.23.33-.08.41.08.41.23.33.33.23.41.08.41-.08.33-.23.23-.33.08-.41-.08-.41-.23-.33-.33-.23-.41-.08-.41.08z' },
  ruby: { color: '#CC342D', path: 'M20.156.083c3.033.525 3.893 2.598 3.829 4.77L24 4.822 22.635 22.71 4.89 23.926h.016C3.433 23.864.15 23.729 0 19.139l1.645-3 2.819 6.586.503 1.172 2.805-9.144-.03.007.016-.03 9.255 2.956-1.396-5.431-.99-3.9 8.82-.569-.615-.51L16.5 2.114 20.159.073l-.003.01zM0 19.089zM5.13 5.073c3.561-3.533 8.157-5.621 9.922-3.84 1.762 1.777-.105 6.105-3.673 9.636-3.563 3.532-8.103 5.734-9.864 3.957-1.766-1.777.045-6.217 3.612-9.75l.003-.003z' },
  rust: { color: '#000000', path: 'M23.8346 11.7033l-1.0073-.6236a13.7268 13.7268 0 00-.0283-.2936l.8656-.8069a.3483.3483 0 00-.1154-.578l-1.1066-.414a8.4958 8.4958 0 00-.087-.2856l.6904-.9587a.3462.3462 0 00-.2257-.5446l-1.1663-.1894a9.3574 9.3574 0 00-.1407-.2622l.49-1.0761a.3437.3437 0 00-.0274-.3361.3486.3486 0 00-.3006-.154l-1.1845.0416a6.7444 6.7444 0 00-.1873-.2268l.2723-1.153a.3472.3472 0 00-.417-.4172l-1.1532.2724a14.0183 14.0183 0 00-.2278-.1873l.0415-1.1845a.3442.3442 0 00-.49-.328l-1.076.491c-.0872-.0476-.1742-.0952-.2623-.1407l-.1903-1.1673A.3483.3483 0 0016.256.955l-.9597.6905a8.4867 8.4867 0 00-.2855-.086l-.414-1.1066a.3483.3483 0 00-.5781-.1154l-.8069.8666a9.2936 9.2936 0 00-.2936-.0284L12.2946.1683a.3462.3462 0 00-.5892 0l-.6236 1.0073a13.7383 13.7383 0 00-.2936.0284L9.9803.3374a.3462.3462 0 00-.578.1154l-.4141 1.1065c-.0962.0274-.1903.0567-.2855.086L7.744.955a.3483.3483 0 00-.5447.2258L7.009 2.348a9.3574 9.3574 0 00-.2622.1407l-1.0762-.491a.3462.3462 0 00-.49.328l.0416 1.1845a7.9826 7.9826 0 00-.2278.1873L3.8413 3.425a.3472.3472 0 00-.4171.4171l.2713 1.1531c-.0628.075-.1255.1509-.1863.2268l-1.1845-.0415a.3462.3462 0 00-.328.49l.491 1.0761a9.167 9.167 0 00-.1407.2622l-1.1662.1894a.3483.3483 0 00-.2258.5446l.6904.9587a13.303 13.303 0 00-.087.2855l-1.1065.414a.3483.3483 0 00-.1155.5781l.8656.807a9.2936 9.2936 0 00-.0283.2935l-1.0073.6236a.3442.3442 0 000 .5892l1.0073.6236c.008.0982.0182.1964.0283.2936l-.8656.8079a.3462.3462 0 00.1155.578l1.1065.4141c.0273.0962.0567.1914.087.2855l-.6904.9587a.3452.3452 0 00.2268.5447l1.1662.1893c.0456.088.0922.1751.1408.2622l-.491 1.0762a.3462.3462 0 00.328.49l1.1834-.0415c.0618.0769.1235.1528.1873.2277l-.2713 1.1541a.3462.3462 0 00.4171.4161l1.153-.2713c.075.0638.151.1255.2279.1863l-.0415 1.1845a.3442.3442 0 00.49.327l1.0761-.49c.087.0486.1741.0951.2622.1407l.1903 1.1662a.3483.3483 0 00.5447.2268l.9587-.6904a9.299 9.299 0 00.2855.087l.414 1.1066a.3452.3452 0 00.5781.1154l.8079-.8656c.0972.0111.1954.0203.2936.0294l.6236 1.0073a.3472.3472 0 00.5892 0l.6236-1.0073c.0982-.0091.1964-.0183.2936-.0294l.8069.8656a.3483.3483 0 00.578-.1154l.4141-1.1066a8.4626 8.4626 0 00.2855-.087l.9587.6904a.3452.3452 0 00.5447-.2268l.1903-1.1662c.088-.0456.1751-.0931.2622-.1407l1.0762.49a.3472.3472 0 00.49-.327l-.0415-1.1845a6.7267 6.7267 0 00.2267-.1863l1.1531.2713a.3472.3472 0 00.4171-.416l-.2713-1.1542c.0628-.0749.1255-.1508.1863-.2278l1.1845.0415a.3442.3442 0 00.328-.49l-.49-1.076c.0475-.0872.0951-.1742.1407-.2623l1.1662-.1893a.3483.3483 0 00.2258-.5447l-.6904-.9587.087-.2855 1.1066-.414a.3462.3462 0 00.1154-.5781l-.8656-.8079c.0101-.0972.0202-.1954.0283-.2936l1.0073-.6236a.3442.3442 0 000-.5892zm-6.7413 8.3551a.7138.7138 0 01.2986-1.396.714.714 0 11-.2997 1.396zm-.3422-2.3142a.649.649 0 00-.7715.5l-.3573 1.6685c-1.1035.501-2.3285.7795-3.6193.7795a8.7368 8.7368 0 01-3.6951-.814l-.3574-1.6684a.648.648 0 00-.7714-.499l-1.473.3158a8.7216 8.7216 0 01-.7613-.898h7.1676c.081 0 .1356-.0141.1356-.088v-2.536c0-.074-.0536-.0881-.1356-.0881h-2.0966v-1.6077h2.2677c.2065 0 1.1065.0587 1.394 1.2088.0901.3533.2875 1.5044.4232 1.8729.1346.413.6833 1.2381 1.2685 1.2381h3.5716a.7492.7492 0 00.1296-.0131 8.7874 8.7874 0 01-.8119.9526zM6.8369 20.024a.714.714 0 11-.2997-1.396.714.714 0 01.2997 1.396zM4.1177 8.9972a.7137.7137 0 11-1.304.5791.7137.7137 0 011.304-.579zm-.8352 1.9813l1.5347-.6824a.65.65 0 00.33-.8585l-.3158-.7147h1.2432v5.6025H3.5669a8.7753 8.7753 0 01-.2834-3.348zm6.7343-.5437V8.7836h2.9601c.153 0 1.0792.1772 1.0792.8697 0 .575-.7107.7815-1.2948.7815zm10.7574 1.4862c0 .2187-.008.4363-.0243.651h-.9c-.09 0-.1265.0586-.1265.1477v.413c0 .973-.5487 1.1846-1.0296 1.2382-.4576.0517-.9648-.1913-1.0275-.4717-.2704-1.5186-.7198-1.8436-1.4305-2.4034.8817-.5599 1.799-1.386 1.799-2.4915 0-1.1936-.819-1.9458-1.3769-2.3153-.7825-.5163-1.6491-.6195-1.883-.6195H5.4682a8.7651 8.7651 0 014.907-2.7699l1.0974 1.151a.648.648 0 00.9182.0213l1.227-1.1743a8.7753 8.7753 0 016.0044 4.2762l-.8403 1.8982a.652.652 0 00.33.8585l1.6178.7188c.0283.2875.0425.577.0425.8717zm-9.3006-9.5993a.7128.7128 0 11.984 1.0316.7137.7137 0 01-.984-1.0316zm8.3389 6.71a.7107.7107 0 01.9395-.3625.7137.7137 0 11-.9405.3635z' },
  swift: { color: '#F05138', path: 'M7.508 0c-.287 0-.573 0-.86.002-.241.002-.483.003-.724.01-.132.003-.263.009-.395.015A9.154 9.154 0 0 0 4.348.15 5.492 5.492 0 0 0 2.85.645 5.04 5.04 0 0 0 .645 2.848c-.245.48-.4.972-.495 1.5-.093.52-.122 1.05-.136 1.576a35.2 35.2 0 0 0-.012.724C0 6.935 0 7.221 0 7.508v8.984c0 .287 0 .575.002.862.002.24.005.481.012.722.014.526.043 1.057.136 1.576.095.528.25 1.02.495 1.5a5.03 5.03 0 0 0 2.205 2.203c.48.244.97.4 1.498.495.52.093 1.05.124 1.576.138.241.007.483.009.724.01.287.002.573.002.86.002h8.984c.287 0 .573 0 .86-.002.241-.001.483-.003.724-.01a10.523 10.523 0 0 0 1.578-.138 5.322 5.322 0 0 0 1.498-.495 5.035 5.035 0 0 0 2.203-2.203c.245-.48.4-.972.495-1.5.093-.52.124-1.05.138-1.576.007-.241.009-.481.01-.722.002-.287.002-.575.002-.862V7.508c0-.287 0-.573-.002-.86a33.662 33.662 0 0 0-.01-.724 10.5 10.5 0 0 0-.138-1.576 5.328 5.328 0 0 0-.495-1.5A5.039 5.039 0 0 0 21.152.645 5.32 5.32 0 0 0 19.654.15a10.493 10.493 0 0 0-1.578-.138 34.98 34.98 0 0 0-.722-.01C17.067 0 16.779 0 16.492 0H7.508zm6.035 3.41c4.114 2.47 6.545 7.162 5.549 11.131-.024.093-.05.181-.076.272l.002.001c2.062 2.538 1.5 5.258 1.236 4.745-1.072-2.086-3.066-1.568-4.088-1.043a6.803 6.803 0 0 1-.281.158l-.02.012-.002.002c-2.115 1.123-4.957 1.205-7.812-.022a12.568 12.568 0 0 1-5.64-4.838c.649.48 1.35.902 2.097 1.252 3.019 1.414 6.051 1.311 8.197-.002C9.651 12.73 7.101 9.67 5.146 7.191a10.628 10.628 0 0 1-1.005-1.384c2.34 2.142 6.038 4.83 7.365 5.576C8.69 8.408 6.208 4.743 6.324 4.86c4.436 4.47 8.528 6.996 8.528 6.996.154.085.27.154.36.213.085-.215.16-.437.224-.668.708-2.588-.09-5.548-1.893-7.992z' },
  typescript: { color: '#3178C6', path: 'M1.125 0C.502 0 0 .502 0 1.125v21.75C0 23.498.502 24 1.125 24h21.75c.623 0 1.125-.502 1.125-1.125V1.125C24 .502 23.498 0 22.875 0zm17.363 9.75c.612 0 1.154.037 1.627.111a6.38 6.38 0 0 1 1.306.34v2.458a3.95 3.95 0 0 0-.643-.361 5.093 5.093 0 0 0-.717-.26 5.453 5.453 0 0 0-1.426-.2c-.3 0-.573.028-.819.086a2.1 2.1 0 0 0-.623.242c-.17.104-.3.229-.393.374a.888.888 0 0 0-.14.49c0 .196.053.373.156.529.104.156.252.304.443.444s.423.276.696.41c.273.135.582.274.926.416.47.197.892.407 1.266.628.374.222.695.473.963.753.268.279.472.598.614.957.142.359.214.776.214 1.253 0 .657-.125 1.21-.373 1.656a3.033 3.033 0 0 1-1.012 1.085 4.38 4.38 0 0 1-1.487.596c-.566.12-1.163.18-1.79.18a9.916 9.916 0 0 1-1.84-.164 5.544 5.544 0 0 1-1.512-.493v-2.63a5.033 5.033 0 0 0 3.237 1.2c.333 0 .624-.03.872-.09.249-.06.456-.144.623-.25.166-.108.29-.234.373-.38a1.023 1.023 0 0 0-.074-1.089 2.12 2.12 0 0 0-.537-.5 5.597 5.597 0 0 0-.807-.444 27.72 27.72 0 0 0-1.007-.436c-.918-.383-1.602-.852-2.053-1.405-.45-.553-.676-1.222-.676-2.005 0-.614.123-1.141.369-1.582.246-.441.58-.804 1.004-1.089a4.494 4.494 0 0 1 1.47-.629 7.536 7.536 0 0 1 1.77-.201zm-15.113.188h9.563v2.166H9.506v9.646H6.789v-9.646H3.375z' },
};
for (const [id, logo] of Object.entries(LOGOS)) {
  const lang = LANGUAGES[id];
  if (lang) { lang.logoPath = logo.path; lang.logoColor = logo.color === '#000000' ? '#d4d4d4' : logo.color; }
}

// ── Detection ──────────────────────────────────────────────────────────────
// Signature scoring per language. Each hit is weighted; a language must
// clear FLOOR and beat the runner-up by a margin or the content renders as
// unclaimed code. The patterns favor constructs that rarely appear in prose.
interface Signature { lang: string; re: RegExp; weight: number }

const SIGNATURES: Signature[] = [
  { lang: 'python', re: /(^|\n)\s*def\s+[a-zA-Z_]\w*\s*\(/, weight: 4 },
  { lang: 'python', re: /(^|\n)\s*(elif|except(\s+\w+)?\s*:|lambda\s*\w*\s*:)/, weight: 4 },
  { lang: 'python', re: /(^|\n)\s*import\s+\w+(\n|\s*$)|(^|\n)\s*from\s+\w+(\.\w+)*\s+import\s/, weight: 2.5 },
  { lang: 'python', re: /\bprint\s*\(\s*f["']/, weight: 3 },
  { lang: 'python', re: /\bself\.(\w+)/, weight: 1.5 },
  { lang: 'python', re: /:\s*\n\s{2,}\S/, weight: 1 },
  { lang: 'javascript', re: /\b(console\.(log|warn|error)|document\.|window\.|require\s*\(|module\.exports)/, weight: 4 },
  { lang: 'javascript', re: /=>/, weight: 2 },
  { lang: 'javascript', re: /(^|\n)\s*(const|let|var)\s+[\w$]+\s*=/, weight: 1.5 },
  { lang: 'javascript', re: /\bfunction\s*[\w$]*\s*\(/, weight: 1.5 },
  { lang: 'typescript', re: /\b(interface|type)\s+[A-Z]\w*\s*[=\{]|:\s*(string|number|boolean|unknown|void)(\[\])?(\s*[,;\)\n=])/, weight: 4 },
  { lang: 'typescript', re: /\b(import\s+type|implements\s+\w+|readonly\s+\w+|private\s+\w+|public\s+\w+)/, weight: 3 },
  { lang: 'java', re: /\bpublic\s+(static\s+)?(final\s+)?(class|void|int|String|boolean)\b/, weight: 4 },
  { lang: 'java', re: /\bSystem\.out\.print/, weight: 5 },
  { lang: 'c', re: /#include\s*<\w+\.h>/, weight: 5 },
  { lang: 'c', re: /\bprintf\s*\(/, weight: 2.5 },
  { lang: 'cpp', re: /#include\s*<(iostream|vector|string|memory|algorithm)>/, weight: 5 },
  { lang: 'cpp', re: /\bstd::\w+|cout\s*<<|endl\b/, weight: 4 },
  { lang: 'rust', re: /\bfn\s+\w+\s*\(|\blet\s+mut\s+|\bprintln!\s*\(|\bimpl\s+\w+/, weight: 4 },
  { lang: 'rust', re: /\bmatch\s+\w+\s*\{|->\s*\w+\s*\{/, weight: 2 },
  { lang: 'go', re: /\bfunc\s+(\(\w+\s+\*?\w+\)\s+)?\w+\s*\(|\bpackage\s+\w+\s*\n/, weight: 4 },
  { lang: 'go', re: /\bfmt\.(Println|Printf|Sprintf)|:=/, weight: 3 },
  { lang: 'ruby', re: /(^|\n)\s*def\s+\w+\s*\n/, weight: 3 },
  { lang: 'ruby', re: /\b(puts|require|attr_accessor)\s/, weight: 3 },
  { lang: 'ruby', re: /(^|\n)\s*end\s*(\n|$)/, weight: 1 },
  { lang: 'php', re: /<\?php/, weight: 6 },
  { lang: 'php', re: /\$\w+\s*=/, weight: 2 },
  { lang: 'swift', re: /\bimport\s+(SwiftUI|UIKit|Foundation|Combine)/, weight: 5 },
  { lang: 'swift', re: /\bfunc\s+\w+\s*\([^)]*\)\s*(->\s*[\w\[\]]+)?\s*\{/, weight: 2.5 },
  { lang: 'swift', re: /\bguard\s+let\b|\bvar\s+\w+\s*:\s*\w+/, weight: 3 },
  { lang: 'kotlin', re: /\bfun\s+\w+\s*\(|\bval\s+\w+\s*[:=]|\bprintln\s*\(/, weight: 3.5 },
  { lang: 'bash', re: /^\s*#!\/(bin\/)?(ba|z|)?sh\b/m, weight: 6 },
  { lang: 'bash', re: /(^|\n)\s*(echo\s+["']|if\s*\[|\$\(\w+)/, weight: 2.5 },
  { lang: 'html', re: /<(html|!DOCTYPE|head|body|div|span|script|style)\b[^>]*>/i, weight: 5 },
  { lang: 'html', re: /<\/[a-z]+>\s*\n?/, weight: 1.5 },
  { lang: 'css', re: /[a-z-]+\s*:\s*[^;{}]+;\s*\n?[^\n]*\}/, weight: 3 },
  { lang: 'css', re: /(^|\n)\s*(@media|@import|@keyframes|\.\w[\w-]*\s*\{|#\w[\w-]*\s*\{)/, weight: 3.5 },
  { lang: 'sql', re: /\bSELECT\b[\s\S]*\bFROM\b/i, weight: 4.5 },
  { lang: 'sql', re: /\b(INSERT INTO|UPDATE\s+\w+\s+SET|CREATE TABLE|DELETE FROM)\b/i, weight: 4.5 },
];

const DETECT_FLOOR = 3.5;
const DETECT_MARGIN = 1.6;

export interface CodeDetection {
  lang: CodeLanguage | null;
  /** True when the content looks like code at all — badge or not. */
  isCode: boolean;
}

/** Does this text parse as strict JSON with real structure? */
function looksLikeJson(text: string): boolean {
  const t = text.trim();
  if (t.length < 2 || !['{', '['].includes(t[0])) return false;
  try {
    const v = JSON.parse(t);
    return typeof v === 'object' && v !== null;
  } catch { return false; }
}

export function detectCode(text: string): CodeDetection {
  if (!text || text.length < 8) return { lang: null, isCode: false };
  const sample = text.length > 20000 ? text.slice(0, 20000) : text;
  if (looksLikeJson(sample)) return { lang: LANGUAGES.json, isCode: true };

  const scores = new Map<string, number>();
  for (const sig of SIGNATURES) {
    const hits = (sample.match(new RegExp(sig.re.source, 'gm')) ?? []).length;
    if (!hits) continue;
    // Diminishing returns beyond the first couple of hits — repetition must
    // not bury a genuinely different second language signal.
    const score = sig.weight * Math.min(hits, hits > 2 ? 2 + Math.log2(hits - 1) : hits);
    scores.set(sig.lang, (scores.get(sig.lang) ?? 0) + score);
  }
  if (!scores.size) return { lang: null, isCode: false };
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const [bestId, best] = ranked[0];
  const second = ranked.length > 1 ? ranked[1][1] : 0;
  if (best >= DETECT_FLOOR && best >= Math.max(second * 1.6, second + DETECT_MARGIN)) {
    return { lang: LANGUAGES[bestId] ?? null, isCode: true };
  }
  // Below the badge bar the content can still be plainly code-shaped —
  // braces + semicolons + indentation — and earns the surface without a name.
  const braceLines = (sample.match(/[{};]\s*$/gm) ?? []).length;
  const indented = (sample.match(/^\s{2,}\S/gm) ?? []).length;
  const lines = sample.split('\n').length;
  const isCode = lines >= 3 && (braceLines >= 2 || (indented >= 2 && /[{}()=;]/.test(sample)));
  return { lang: null, isCode };
}

// ── Tokenizer ──────────────────────────────────────────────────────────────
// Single pass over the text with per-language comment/string rules and a
// keyword table. Output spans tile the input exactly — concatenating their
// text reproduces the original byte-for-byte.
export type TokenType = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type' | 'func';
export interface Token { type: TokenType; text: string }

const IDENT = /[A-Za-z_$][\w$]*/y;
const NUMBER = /(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)/y;

export function tokenizeCode(text: string, lang: CodeLanguage | null): Token[] {
  const out: Token[] = [];
  const push = (type: TokenType, str: string) => {
    if (!str) return;
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += str; else out.push({ type, text: str });
  };
  const keywords = lang?.keywords ?? new Set<string>();
  const lineC = lang?.lineComment ?? null;
  const blockC = lang?.blockComment ?? null;
  const hashC = lang?.hashComments ?? false;
  const isHtml = lang?.id === 'html';
  const isJson = lang?.id === 'json';

  let i = 0;
  const n = text.length;
  let plainStart = 0;
  const flushPlain = (to: number) => { if (to > plainStart) push('plain', text.slice(plainStart, to)); };

  while (i < n) {
    const ch = text[i];
    // Python triple-quoted strings (before single-quote handling)
    if (lang?.id === 'python' && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      flushPlain(i);
      const q = text.slice(i, i + 3);
      const close = text.indexOf(q, i + 3);
      const end = close === -1 ? n : close + 3;
      push('string', text.slice(i, end));
      i = plainStart = end;
      continue;
    }
    // Line comment
    if ((lineC && text.startsWith(lineC, i)) || (hashC && ch === '#')) {
      flushPlain(i);
      let j = text.indexOf('\n', i);
      if (j === -1) j = n;
      push('comment', text.slice(i, j));
      i = plainStart = j;
      continue;
    }
    // Block comment
    if (blockC && text.startsWith(blockC[0], i)) {
      flushPlain(i);
      const close = text.indexOf(blockC[1], i + blockC[0].length);
      const end = close === -1 ? n : close + blockC[1].length;
      push('comment', text.slice(i, end));
      i = plainStart = end;
      continue;
    }
    // Strings — '', "", plus backticks for js/ts
    if (ch === '"' || ch === "'" || (ch === '`' && lang && ['javascript', 'typescript'].includes(lang.id))) {
      flushPlain(i);
      let j = i + 1;
      while (j < n) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === ch) { j++; break; }
        if (text[j] === '\n' && ch !== '`') break; // unterminated — end at line
        j++;
      }
      push('string', text.slice(i, j));
      i = plainStart = j;
      continue;
    }
    // Numbers
    NUMBER.lastIndex = i;
    const num = NUMBER.exec(text);
    if (num && num.index === i && (i === 0 || !/[\w$]/.test(text[i - 1]))) {
      flushPlain(i);
      push('number', num[0]);
      i = plainStart = i + num[0].length;
      continue;
    }
    // Identifiers
    IDENT.lastIndex = i;
    const idm = IDENT.exec(text);
    if (idm && idm.index === i) {
      flushPlain(i);
      const word = idm[0];
      if (keywords.has(word) || (lang?.id === 'sql' && keywords.has(word.toLowerCase()))) {
        push('keyword', word);
      } else if (/^[A-Z]/.test(word) && lang && !['python', 'bash', 'json', 'sql', 'css'].includes(lang.id)) {
        push('type', word);
      } else {
        let k = i + word.length;
        while (k < n && text[k] === ' ') k++;
        push(text[k] === '(' ? 'func' : 'plain', word);
      }
      i = plainStart = i + word.length;
      continue;
    }
    i++;
  }
  flushPlain(n);
  return out;
}
