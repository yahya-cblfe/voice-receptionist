// A deterministic, rule-based stand-in for the voice AI, so the simulator
// works with NO accounts, NO keys and NO language model. It understands
// simple Spanish and English, fills in service / day / time / name, and calls
// the same tools (over HTTP) that the real agent would.
//
// It is deliberately simple: it proves the plumbing, not the conversation
// quality. For a realistic conversation use `--brain ollama` (local LLM).

import type { BusinessConfig } from '../types.ts';
import { bookingMode, formatPrice, matchServices, normalize, resolveServices, serviceName, t } from '../config.ts';
import { parseDate, parsePartOfDay, parseTime, toLocal } from '../time.ts';
import { firstMessage } from '../prompt.ts';
import type { ToolClient } from './client.ts';

export interface Brain {
  greet(): string;
  respond(text: string): Promise<{ say: string; end?: boolean }>;
}

export type ToolObserver = (name: string, args: unknown, result: any) => void;

const P = {
  es: {
    whichService: (menu: string) => `¿Qué servicio quieres? Por ejemplo: ${menu}.`,
    whichDay: '¿Para qué día te iría bien?',
    offers: (day: string, times: string) => `Para el ${day} tengo: ${times}. ¿Cuál prefieres?`,
    closedOffers: (status: string, day: string, times: string) => `Ese día ${status}. El primer día libre es el ${day}: ${times}. ¿Te va bien alguna?`,
    noSlots: 'Lo siento, no veo huecos en las próximas dos semanas. ¿Quieres que le deje un recado al dueño?',
    askName: '¿A nombre de quién hago la reserva?',
    free: (when: string) => `Tengo libre el ${when}. `,
    booked: (svc: string, when: string, price: string) => `Perfecto, reservado: ${svc} el ${when}, ${price}.`,
    sent: (ch: string, last: string) => ` Te envío la confirmación por ${ch} al número acabado en ${last}.`,
    askPhone: ' Tu número está oculto: ¿a qué móvil te envío la confirmación?',
    anythingElse: ' ¿Algo más?',
    pickAgain: 'Perdona, ¿cuál de esas horas prefieres? Puedes decir "la primera", "la segunda" o la hora.',
    cancelled: (when: string) => `Hecho, he anulado tu cita del ${when}.`,
    lateNote: ' Como es con poca antelación, se lo comento al dueño.',
    which: (list: string) => `Tienes varias citas: ${list}. ¿Cuál? Dime "la primera", "la segunda"...`,
    notFound: 'No encuentro ninguna cita con este número. ¿Me dices el número con el que reservaste o la referencia?',
    askPhoneFind: 'Tu número está oculto. ¿Con qué número hiciste la reserva?',
    moveWhen: (when: string) => `Tienes cita el ${when}. ¿A qué día la quieres cambiar?`,
    moved: (from: string, to: string) => `Listo, he cambiado tu cita del ${from} al ${to}.`,
    transferring: 'Un momento, te paso con una persona.',
    askMessage: 'Ahora no está disponible. ¿Qué mensaje quieres que le deje?',
    messageTaken: 'Apuntado, se lo paso ahora mismo.',
    askCallback: ' Tu número está oculto: ¿a qué número te puede llamar? (o di "ninguno")',
    notUnderstood: 'Perdona, no te he entendido. Puedo darte cita, cambiarla o anularla, o dejar un recado. ¿Qué necesitas?',
    hours: (h: string) => `Nuestro horario: ${h}.`,
    address: (a: string) => `Estamos en ${a}.`,
    price: (lines: string) => `${lines}.`,
    status: { closed: 'estamos cerrados', full: 'está completo', past: 'ya ha pasado', too_far: 'queda demasiado lejos' },
    days: { mon: 'lunes', tue: 'martes', wed: 'miércoles', thu: 'jueves', fri: 'viernes', sat: 'sábado', sun: 'domingo' },
    closedWord: 'cerrado',
    askParty: '¿Para cuántas personas?',
    bookedTable: (when: string, n: number) => `Perfecto, mesa reservada para ${n} el ${when}.`,
    groupTooLarge: (max: number) => `Para grupos de más de ${max} personas lo organiza el encargado directamente. ¿Qué mensaje le dejo? Dime día, hora y cuántos seréis.`,
    requestOnly: 'Las reservas las confirma el equipo de recepción. Dime fechas, cuántas personas sois y tu nombre, y dejo la solicitud apuntada.',
    from: 'desde ',
    urgentReason: 'urgencia',
    humanReason: 'pide hablar con una persona',
  },
  en: {
    whichService: (menu: string) => `Which service would you like? For example: ${menu}.`,
    whichDay: 'Which day suits you?',
    offers: (day: string, times: string) => `On ${day} I have: ${times}. Which one do you prefer?`,
    closedOffers: (status: string, day: string, times: string) => `Sorry, ${status}. The first free day is ${day}: ${times}. Does one of those work?`,
    noSlots: "Sorry, I can't see any free times in the next two weeks. Shall I take a message for the owner?",
    askName: 'What name should I put the booking under?',
    free: (when: string) => `${when} is free. `,
    booked: (svc: string, when: string, price: string) => `Great, you're booked: ${svc} on ${when}, ${price}.`,
    sent: (ch: string, last: string) => ` I'm sending a confirmation by ${ch} to the number ending in ${last}.`,
    askPhone: ' Your number is hidden: which mobile should I send the confirmation to?',
    anythingElse: ' Anything else?',
    pickAgain: 'Sorry, which of those times would you like? You can say "the first one" or the time.',
    cancelled: (when: string) => `Done, I've cancelled your appointment on ${when}.`,
    lateNote: " As it's short notice, I'll let the owner know.",
    which: (list: string) => `You have several bookings: ${list}. Which one? Say "the first", "the second"...`,
    notFound: "I can't find a booking for this number. Could you tell me the number you booked with, or the reference?",
    askPhoneFind: 'Your number is hidden. Which number did you book with?',
    moveWhen: (when: string) => `You're booked for ${when}. Which day would you like instead?`,
    moved: (from: string, to: string) => `Done, I've moved your appointment from ${from} to ${to}.`,
    transferring: "One moment, I'll put you through to someone.",
    askMessage: "They're not available right now. What message would you like to leave?",
    messageTaken: "Got it, I'm passing it on right now.",
    askCallback: ' Your number is hidden: which number can they call you back on? (or say "none")',
    notUnderstood: "Sorry, I didn't catch that. I can book, move or cancel an appointment, or take a message. What do you need?",
    hours: (h: string) => `Our opening hours: ${h}.`,
    address: (a: string) => `We're at ${a}.`,
    price: (lines: string) => `${lines}.`,
    status: { closed: "we're closed that day", full: 'that day is fully booked', past: 'that day has already passed', too_far: "that's too far ahead" },
    days: { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' },
    closedWord: 'closed',
    askParty: 'For how many people?',
    bookedTable: (when: string, n: number) => `Great, table booked for ${n} on ${when}.`,
    groupTooLarge: (max: number) => `Groups of more than ${max} are arranged by the manager directly. What message shall I leave? Tell me the day, time and how many of you.`,
    requestOnly: 'Bookings are confirmed by our reception team. Tell me your dates, how many people and your name, and I will file the request.',
    from: 'from ',
    urgentReason: 'urgent',
    humanReason: 'caller asked for a person',
  },
  ca: {
    whichService: (menu: string) => `Quin servei vols? Per exemple: ${menu}.`,
    whichDay: 'Per a quin dia et aniria bé?',
    offers: (day: string, times: string) => `Per al ${day} tinc: ${times}. Quina prefereixes?`,
    closedOffers: (status: string, day: string, times: string) => `Aquell dia ${status}. El primer dia lliure és el ${day}: ${times}. Et va bé alguna?`,
    noSlots: 'Ho sento, no veig cap forat les properes dues setmanes. Vols que li deixi un encàrrec al responsable?',
    askName: 'A nom de qui faig la reserva?',
    free: (when: string) => `Tinc lliure el ${when}. `,
    booked: (svc: string, when: string, price: string) => `Perfecte, reservat: ${svc} el ${when}, ${price}.`,
    sent: (ch: string, last: string) => ` T'envio la confirmació per ${ch} al número acabat en ${last}.`,
    askPhone: ' El teu número està ocult: a quin mòbil t\'envio la confirmació?',
    anythingElse: ' Alguna cosa més?',
    pickAgain: 'Perdona, quina d\'aquestes hores prefereixes? Pots dir "la primera", "la segona" o l\'hora.',
    cancelled: (when: string) => `Fet, he anul·lat la teva cita del ${when}.`,
    lateNote: ' Com que és amb poca antelació, ho comentaré al responsable.',
    which: (list: string) => `Tens diverses cites: ${list}. Quina? Digues "la primera", "la segona"...`,
    notFound: 'No trobo cap cita amb aquest número. Em dius el número amb què vas reservar o la referència?',
    askPhoneFind: 'El teu número està ocult. Amb quin número vas fer la reserva?',
    moveWhen: (when: string) => `Tens cita el ${when}. A quin dia la vols canviar?`,
    moved: (from: string, to: string) => `Fet, he canviat la teva cita del ${from} al ${to}.`,
    transferring: 'Un moment, et passo amb una persona.',
    askMessage: 'Ara mateix no està disponible. Quin missatge vols que li deixi?',
    messageTaken: "Apuntat, l'hi passo ara mateix.",
    askCallback: ' El teu número està ocult: a quin número et pot trucar? (o digues "cap")',
    notUnderstood: 'Perdona, no t\'he entès. Puc donar-te cita, canviar-la o anul·lar-la, o deixar un encàrrec. Què necessites?',
    hours: (h: string) => `El nostre horari: ${h}.`,
    address: (a: string) => `Som a ${a}.`,
    price: (lines: string) => `${lines}.`,
    status: { closed: 'estem tancats', full: 'està ple', past: 'ja ha passat', too_far: 'queda massa lluny' },
    days: { mon: 'dilluns', tue: 'dimarts', wed: 'dimecres', thu: 'dijous', fri: 'divendres', sat: 'dissabte', sun: 'diumenge' },
    closedWord: 'tancat',
    askParty: 'Per a quantes persones?',
    bookedTable: (when: string, n: number) => `Perfecte, taula reservada per a ${n} el ${when}.`,
    groupTooLarge: (max: number) => `Els grups de més de ${max} persones els organitza l'encarregat directament. Quin missatge li deixo? Digues-me dia, hora i quants sereu.`,
    requestOnly: "Les reserves les confirma l'equip de recepció. Digues-me dates, quantes persones sou i el teu nom, i deixo la sol·licitud apuntada.",
    from: 'des de ',
    urgentReason: 'urgència',
    humanReason: 'demana parlar amb una persona',
  },
  fr: {
    whichService: (menu: string) => `Quelle prestation souhaitez-vous ? Par exemple : ${menu}.`,
    whichDay: 'Pour quel jour ?',
    offers: (day: string, times: string) => `Pour le ${day}, j'ai : ${times}. Quelle heure préférez-vous ?`,
    closedOffers: (status: string, day: string, times: string) => `Ce jour-là, ${status}. Le premier jour disponible est le ${day} : ${times}. Un de ces horaires vous convient ?`,
    noSlots: "Désolé, je ne vois aucun créneau dans les deux prochaines semaines. Voulez-vous laisser un message au responsable ?",
    askName: 'À quel nom dois-je faire la réservation ?',
    free: (when: string) => `J'ai un créneau libre le ${when}. `,
    booked: (svc: string, when: string, price: string) => `Parfait, c'est réservé : ${svc} le ${when}, ${price}.`,
    sent: (ch: string, last: string) => ` Je vous envoie la confirmation par ${ch} au numéro se terminant par ${last}.`,
    askPhone: ' Votre numéro est masqué : à quel portable dois-je envoyer la confirmation ?',
    anythingElse: ' Autre chose ?',
    pickAgain: 'Pardon, quelle heure préférez-vous ? Vous pouvez dire « la première », « la deuxième » ou l\'heure.',
    cancelled: (when: string) => `C'est fait, j'ai annulé votre rendez-vous du ${when}.`,
    lateNote: ' Comme le délai est court, je préviens le responsable.',
    which: (list: string) => `Vous avez plusieurs rendez-vous : ${list}. Lequel ? Dites « le premier », « le deuxième »...`,
    notFound: "Je ne trouve aucun rendez-vous avec ce numéro. Pouvez-vous me donner le numéro utilisé pour réserver, ou la référence ?",
    askPhoneFind: 'Votre numéro est masqué. Avec quel numéro avez-vous réservé ?',
    moveWhen: (when: string) => `Vous avez rendez-vous le ${when}. Pour quel jour voulez-vous le déplacer ?`,
    moved: (from: string, to: string) => `C'est fait, votre rendez-vous du ${from} est déplacé au ${to}.`,
    transferring: "Un instant, je vous passe quelqu'un.",
    askMessage: "Personne n'est disponible pour le moment. Quel message voulez-vous laisser ?",
    messageTaken: 'C\'est noté, je le transmets tout de suite.',
    askCallback: ' Votre numéro est masqué : à quel numéro peut-on vous rappeler ? (ou dites « aucun »)',
    notUnderstood: "Pardon, je n'ai pas compris. Je peux prendre, déplacer ou annuler un rendez-vous, ou noter un message. Que souhaitez-vous ?",
    hours: (h: string) => `Nos horaires : ${h}.`,
    address: (a: string) => `Notre adresse : ${a}.`,
    price: (lines: string) => `${lines}.`,
    status: { closed: 'nous sommes fermés', full: "c'est complet", past: "c'est déjà passé", too_far: "c'est trop loin" },
    days: { mon: 'lundi', tue: 'mardi', wed: 'mercredi', thu: 'jeudi', fri: 'vendredi', sat: 'samedi', sun: 'dimanche' },
    closedWord: 'fermé',
    askParty: 'Pour combien de personnes ?',
    bookedTable: (when: string, n: number) => `Parfait, table réservée pour ${n} le ${when}.`,
    groupTooLarge: (max: number) => `Les groupes de plus de ${max} personnes sont organisés directement par le responsable. Quel message dois-je laisser ? Dites-moi le jour, l'heure et le nombre de personnes.`,
    requestOnly: "Les réservations sont confirmées par la réception. Donnez-moi vos dates, le nombre de personnes et votre nom, et je transmets la demande.",
    from: 'à partir de ',
    urgentReason: 'urgence',
    humanReason: 'demande à parler à une personne',
  },
};

type Lang4 = keyof typeof P;

// Words that give away the caller's language (accents removed, lower case).
const LANG_HINTS: Record<Lang4, RegExp> = {
  es: /\b(mesa|cenar|comer|personas|somos|hola|quiero|queria|quisiera|manana|gracias|por favor|buenas|buenos dias|cita|anular|cuanto|necesito|puedo|lunes|martes|miercoles|jueves|viernes|sabado|domingo|cortar|hoy|semana|tarde|adios|vale|me llamo|soy|tengo|hablar con|recado|mi|cambiar)\b/g,
  ca: /\b(taula|sopar|dinar|persones|som|bon dia|bona tarda|vull|voldria|volia|dema|gracies|si us plau|em dic|tinc|necessito|puc|quant|dilluns|dimarts|dimecres|dijous|divendres|dissabte|diumenge|tallar|avui|setmana|tarda|mati|adeu|fins aviat|d acord|perfecte|anul lar|canviar|parlar amb|encarrec|missatge|res mes|cap|amb|meva|per al|vinent)\b/g,
  fr: /\b(personnes|nous sommes|diner|bonjour|bonsoir|je|voudrais|rendez-vous|demain|merci|s il vous plait|reserver|annuler|coupe|combien|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|oui|au revoir|m appelle|barbe|apres-midi|matin|aujourd hui|avec|pour|parler|quelqu un|mon|est-ce|deplacer|heures?)\b/g,
  en: /\b(people|table for|dinner|lunch|hi|hello|i d|i want|i would|would like|book|booking|appointment|tomorrow|please|haircut|cancel|thanks|thank you|how much|monday|tuesday|wednesday|thursday|friday|saturday|sunday|my name|yes|bye|today|morning|afternoon|speak to|the|my|can i|could)\b/g,
};

type Awaiting = 'none' | 'service' | 'party' | 'date' | 'pick' | 'name' | 'confirm_phone' | 'message' | 'callback' | 'which_booking' | 'find_phone' | 'move_date';
type Intent = 'book' | 'cancel' | 'move' | 'human' | 'message' | undefined;

const ORDINALS: [RegExp, number][] = [
  [/\b(primera|primer|primero|first|1a|la 1|premiere|premier)\b/, 0],
  [/\b(segunda|segundo|segona|second|seconde|deuxieme|2a|la 2)\b/, 1],
  [/\b(tercera|tercero|tercer|third|troisieme|3a|la 3|ultima|darrera|last|derniere)\b/, 2],
];

// Intent words in all four languages (accents removed). Intents work whatever the language,
// so a caller who mixes languages ("vull anular la cita, please") is still understood.
const W = {
  bye: /^(adios|adeu|bye|goodbye|nada mas|res mes|ja esta|au revoir|rien d autre|c est tout|(no|non),? (eso es todo|gracias|gracies|merci|thanks|thank you)|eso es todo|that s all|no thanks?)\b|\b(adios|adeu|goodbye|bye|au revoir|fins aviat)\b/,
  cancel: /\b(anular|cancelar|anul|annul|cancel)\w*/,
  move: /\b(cambiar|mover|aplazar|retrasar|adelantar|canviar|moure|ajornar|endarrerir|avancar|changer|deplacer|decaler|reporter|move|reschedule|change my)\b/,
  human: /\b(hablar con|persona|humano|encargado|dueno|jefe|parlar amb|huma|encarregat|amo|parler a|quelqu un|une personne|humain|proprietaire|patron|responsable|speak to|talk to|human|real person|owner|manager)\b/,
  message: /\b(recado|mensaje|encarrec|missatge|message)\b/,
  urgent: /\b(urgencias?|urgent|urgente|urgencia|emergency|urgence|dolor fuerte|mucho dolor|molt de mal|fa molt mal|hinchad|inflamad|sangr)\w*/,
  booking: /\b(mesa|taula|cita|reserv|hueco|turno|hora|torn|forat|demanar|rendez|creneau|book|appointment|slot)\w*/,
  bookingStrict: /\b(cita|reserv|book|appointment|hueco|forat|rendez|creneau)\w*/,
  yes: /^(si|vale|ok|okay|perfecto|perfecte|de acuerdo|d acord|oui|parfait|d accord|yes|sure|great|esa|aquesta|celle-la|that one)\b/,
  none: /^(ninguno|cap|aucun|none|no)\b/,
  hours: /\b(horario|horari|horaires|hora(s)? abr|abr(is|en)|obriu|obren|tanqueu|cierr(as|an)|ouvert|ouvrez|fermez|open|opening|hours|close)\b/,
  address: /\b(donde|direccion|on sou|on esteu|on es|adreca|adresse|ou etes|ou est|address|where)\b/,
  price: /\b(precio|cuanto|cuesta|vale|preu|quant|costa|combien|prix|coute|price|cost|how much)\b/,
};

const NUMBER_WORDS: Record<string, number> = {
  un: 1, una: 1, uno: 1, one: 1, deux: 2, dos: 2, dues: 2, two: 2, tres: 3, trois: 3, three: 3, cuatro: 4, quatre: 4, four: 4,
  cinco: 5, cinc: 5, cinq: 5, five: 5, seis: 6, sis: 6, six: 6, siete: 7, set: 7, sept: 7, seven: 7, ocho: 8, vuit: 8, huit: 8, eight: 8,
  nueve: 9, nou: 9, neuf: 9, nine: 9, diez: 10, deu: 10, dix: 10, ten: 10, doce: 12, dotze: 12, douze: 12, twelve: 12, quince: 15, quinze: 15, fifteen: 15, veinte: 20, vint: 20, vingt: 20, twenty: 20,
};

/** "mesa para 4", "som sis", "table for two", "nous sommes 3", "4 personas" -> number of people. */
export function parsePartySize(text: string): number | undefined {
  const s = normalize(text);
  const num = '(\\d{1,2}|' + Object.keys(NUMBER_WORDS).join('|') + ')';
  const patterns = [
    new RegExp(`\\b${num}\\s+(personas?|persones|persona|pax|comensales|people|persons|personnes|adultos|adults)\\b`),
    new RegExp(`\\b(para|per a|per|pour|for)\\s+${num}\\b(?!\\s*(:|h\\b|de la|del mati|de la tarda|am|pm|o clock|heures?))`),
    new RegExp(`\\b(somos|seremos|som|serem|nous sommes|we are|we re|there are|there will be)\\s+${num}\\b`),
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (!m) continue;
    const raw = m.slice(1).find((g) => g && (/^\d+$/.test(g) || g in NUMBER_WORDS));
    if (!raw) continue;
    const n = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
    if (n >= 1 && n <= 60) return n;
  }
  if (/^\s*\d{1,2}\s*$/.test(s)) return Number(s);
  if (s in NUMBER_WORDS) return NUMBER_WORDS[s];
  return undefined;
}

const TABLE_WORDS: Array<[RegExp, string]> = [
  [/\bcitas\b/g, 'reservas'], [/\bcita\b/g, 'reserva'], [/\bcites\b/g, 'reserves'],
  [/\bappointments\b/g, 'bookings'], [/\bappointment\b/g, 'booking'],
  [/Vous avez rendez-vous le/g, 'Vous avez une réservation le'], [/plusieurs rendez-vous : (.*) Lequel \?/g, 'plusieurs réservations : $1 Laquelle ?'],
  [/aucun rendez-vous/g, 'aucune réservation'], [/votre rendez-vous du (.*) est déplacé/g, 'votre réservation du $1 est déplacée'], [/votre rendez-vous/g, 'votre réservation'],
];

/** "cita" → "reserva" (and the same in ca/en/fr) for restaurant tables. */
export function tableWording(text: string): string {
  return TABLE_WORDS.reduce((t, [re, to]) => t.replace(re, to), text);
}

/** "martes, 17 de noviembre, 17:30" -> "martes, 17 de noviembre" */
function dayLabel(slot: { spoken: string }): string {
  return slot.spoken.replace(/,\s*\d{1,2}:\d{2}$/, '');
}

export class RulesBrain implements Brain {
  cfg: BusinessConfig;
  client: ToolClient;
  now: () => Date;
  observe: ToolObserver;
  lang: Lang4;
  intent: Intent;
  awaiting: Awaiting = 'none';
  services: string[] = [];
  party?: number;
  urgent = false;
  meal?: string;
  date?: string;
  time?: string;
  part?: string;
  name?: string;
  offers: any[] = [];
  bookings: any[] = [];
  bookingId?: string;
  messageText?: string;

  constructor(cfg: BusinessConfig, client: ToolClient, now: () => Date, observe: ToolObserver = () => {}) {
    this.cfg = cfg;
    this.client = client;
    this.now = now;
    this.observe = observe;
    this.lang = (cfg.languages.default in P ? cfg.languages.default : 'es') as Lang4;
  }

  private get p() {
    return P[this.lang];
  }

  greet(): string {
    return firstMessage(this.cfg, this.lang);
  }

  private async tool(name: string, args: Record<string, unknown>): Promise<any> {
    const r = await this.client.callTool(name, { ...args, ...(name === 'take_message' || name === 'transfer_to_human' || name === 'send_confirmation' ? {} : { language: this.lang }) });
    this.observe(name, args, r);
    return r;
  }

  private today(): string {
    return toLocal(this.now(), this.cfg.business.timezone).date;
  }

  /** Scores each language by giveaway words; switches only on a clear winner the business supports. */
  detectLang(s: string): Lang4 {
    const supported = this.cfg.languages.supported.filter((l): l is Lang4 => l in P);
    let best = this.lang;
    let bestScore = 0;
    for (const l of supported) {
      const score = (s.match(LANG_HINTS[l]) ?? []).length;
      if (score > bestScore || (score === bestScore && score > 0 && l === this.lang)) { best = l; bestScore = score; }
    }
    if (bestScore > 0) this.lang = best;
    return this.lang;
  }

  /** Restaurants say "reserva", not "cita". */
  async respond(raw: string): Promise<{ say: string; end?: boolean }> {
    const out = await this.respondInner(raw);
    return bookingMode(this.cfg) === 'tables' ? { ...out, say: tableWording(out.say) } : out;
  }

  private async respondInner(raw: string): Promise<{ say: string; end?: boolean }> {
    const s = normalize(raw);
    if (!s) return { say: this.p.notUnderstood };
    if (!['name', 'message', 'callback', 'confirm_phone', 'find_phone'].includes(this.awaiting)) this.detectLang(s);

    // Free-text answers first: they must not be parsed as new intents.
    if (this.awaiting === 'message') return this.saveMessage(raw.trim());
    if (this.awaiting === 'name' && !this.extractName(raw)) {
      // A question or a bare "yes" is not a name: answer it if we can, then ask again.
      if (W.yes.test(s)) return { say: this.p.askName };
      if (raw.includes('?') || raw.trim().split(/\s+/).length > 4) return { say: `${this.faq(s) ?? ''} ${this.p.askName}`.trim() };
    }
    if (this.awaiting === 'name' && !W.cancel.test(s) && !W.move.test(s)) {
      this.name = this.extractName(raw) ?? this.nameFromAnswer(raw);
      return this.book();
    }
    if (this.awaiting === 'which_booking') {
      const idx = ORDINALS.find(([re]) => re.test(s))?.[1];
      const b = idx !== undefined ? this.bookings[idx] : this.bookings.find((x: any) => s.includes(x.time));
      if (b) return this.startCancel(undefined, b.booking_id);
    }
    if (this.awaiting === 'callback' && W.none.test(s)) return this.handlePhone('none');
    if (this.awaiting === 'confirm_phone' || this.awaiting === 'callback' || this.awaiting === 'find_phone') {
      const phone = raw.replace(/[^\d+]/g, '');
      if (phone.length >= 9) return this.handlePhone(phone);
    }

    if (W.bye.test(s)) {
      return { say: t(this.cfg.scripts.closing, this.lang, this.cfg.languages.default), end: true };
    }

    // New intents.
    if (W.cancel.test(s)) return this.startCancel();
    if (W.move.test(s) && this.awaiting !== 'pick') return this.startMove();
    if (W.human.test(s)) return this.startHuman();
    if (W.urgent.test(s) && bookingMode(this.cfg) !== 'tables') return this.startHuman(this.p.urgentReason);
    if (W.message.test(s)) { this.intent = 'message'; this.awaiting = 'message'; return { say: this.p.askMessage }; }

    const faq = this.faq(s);
    if (faq && !W.bookingStrict.test(s)) {
      const followUp = this.awaiting === 'pick' ? ` ${this.p.pickAgain}` : this.awaiting === 'none' ? this.p.anythingElse : '';
      return { say: faq + followUp };
    }

    // Booking flow (also the default when a service, day or time is mentioned).
    const found = matchServices(this.cfg, raw);
    const party = parsePartySize(raw);
    // A bare "cuatro" / "4" answering "how many people?" is not a time or a date.
    const onlyParty = this.awaiting === 'party' && party !== undefined && raw.trim().split(/\s+/).length <= 3;
    const date = onlyParty ? null : parseDate(raw, this.today());
    const time = onlyParty ? null : parseTime(raw.replace(/\b(para|per a|pour|for|somos|som)\s+\w+\s*(personas?|persones|personnes|people)?/i, ''));
    const part = onlyParty ? null : parsePartOfDay(raw);
    const tables = bookingMode(this.cfg) === 'tables';
    if (tables && party) this.party = party;
    // "a dinar" / "para cenar": a meal is a preferred time, not an exact one.
    const meal = tables && !time ? (/\b(comer|comida|almorzar|dinar|lunch|dejeuner|midi|mediodia|migdia)\b/.test(s) ? '13:30' : /\b(cenar|cena|sopar|dinner|diner|soir|noche|nit)\b/.test(s) ? '21:00' : undefined) : undefined;
    if (meal) { this.meal = meal; this.part = undefined; }
    const name = this.extractName(raw);
    if (name) this.name = name;

    if (this.awaiting === 'pick' || this.awaiting === 'move_date' && this.offers.length) {
      const chosen = this.pick(s, time);
      if (chosen) return this.intent === 'move' ? this.doMove(chosen) : this.chooseSlot(chosen);
      if (!date && !time && !part) return { say: this.p.pickAgain };
    }

    const wantsBooking = found.length || date || time || W.booking.test(s) || (tables && party);
    if (bookingMode(this.cfg) === 'requests' && wantsBooking) {
      this.intent = 'message';
      this.awaiting = 'message';
      return { say: this.p.requestOnly };
    }
    if (this.intent === 'move' && (date || time || part)) {
      if (date) this.date = date;
      if (time) this.time = time;
      if (part) this.part = part;
      return this.checkAvailability();
    }
    if (!wantsBooking && this.awaiting !== 'service' && this.awaiting !== 'date' && this.awaiting !== 'party') return { say: this.p.notUnderstood };
    this.intent = 'book';
    if (found.length) this.services = found;
    // Only one thing to book (a restaurant's "mesa"): no need to ask which service.
    const bookable = this.cfg.services.filter((x) => x.bookable !== false && !x.addon_only);
    if (!this.services.length && bookable.length === 1) this.services = [bookable[0].id];
    if (date) this.date = date;
    if (time) { this.time = time; this.offers = []; }
    if (part && !meal) this.part = part;
    if (!this.services.length) { this.awaiting = 'service'; return { say: this.p.whichService(this.menu()) }; }
    if (tables && !this.party) { this.awaiting = 'party'; return { say: this.p.askParty }; }
    if (!this.date && !this.time && !this.part) { this.awaiting = 'date'; return { say: this.p.whichDay }; }
    return this.checkAvailability();
  }

  private menu(): string {
    const items = [...this.cfg.services.filter((x) => x.bookable !== false && !x.addon_only).slice(0, 3).map((x) => x.translations?.[this.lang] ?? x.name)];
    return items.join(', ');
  }

  private extractName(raw: string): string | undefined {
    const m = raw.match(/(?:^|\s)(?:me llamo|mi nombre es|a nombre de|em dic|el meu nom (?:és|es)|a nom de|je m['’ ]?appelle|mon nom est|au nom de|my name is|name is|it'?s for)\s+([A-Za-zÀ-ÿ'-]+(?:\s+[A-ZÀ-Ý][a-zà-ÿ'-]+)?)/i);
    return m?.[1];
  }

  /** When we just asked for a name: "Soy Marta" / "C'est Pierre" / "Pierre" -> the name. */
  private nameFromAnswer(raw: string): string {
    const cleaned = raw.trim()
      .replace(/^(hola|bon dia|bonjour|hi|hello)[,!.\s]+/i, '')
      .replace(/^(soy|sóc|soc|je suis|c['’ ]?est|i['’ ]?m|i am|it['’ ]?s|es|és|para|per a|pour|for)\s+/i, '')
      .replace(/[.,!?]+$/, '')
      // Catalan puts an article before first names: "la Núria", "en Jordi", "l'Anna".
      .replace(/^(en|na|la|el)\s+(?=\S)|^l['’](?=\S)/i, '');
    return cleaned.split(/\s+/).slice(0, 3).join(' ');
  }

  private pick(s: string, time: string | null): any | undefined {
    for (const [re, i] of ORDINALS) if (re.test(s) && this.offers[i]) return this.offers[i];
    if (time) return this.offers.find((o) => o.time === time);
    if (W.yes.test(s)) return this.offers[0];
    return undefined;
  }

  private async checkAvailability(): Promise<{ say: string }> {
    const services = this.intent === 'move' ? this.bookings[0]?.service_ids ?? this.services : this.services;
    const r = await this.tool('check_availability', {
      services,
      ...(this.party ? { party_size: this.party } : {}),
      ...(this.date ? { date: this.date } : {}),
      ...(this.time ? { preferred_time: this.time } : this.meal ? { preferred_time: this.meal } : {}),
      ...(this.part ? { part_of_day: this.part } : {}),
    });
    if (!r.ok) {
      if (r.error === 'addon_only' || r.error === 'unknown_service') { this.services = []; this.awaiting = 'service'; return { say: this.p.whichService(this.menu()) }; }
      if (r.error === 'need_party_size') { this.awaiting = 'party'; return { say: this.p.askParty }; }
      if (r.error === 'group_too_large') { this.intent = 'message'; this.awaiting = 'message'; return { say: this.p.groupTooLarge(r.max_online) }; }
      if (r.error === 'requests_only') { this.intent = 'message'; this.awaiting = 'message'; return { say: this.p.requestOnly }; }
      this.awaiting = 'date';
      return { say: this.p.whichDay };
    }
    this.offers = r.slots;
    if (!this.offers.length) { this.awaiting = 'message'; return { say: this.p.noSlots }; }
    this.awaiting = this.intent === 'move' ? 'move_date' : 'pick';
    // If the caller asked for an exact time that is free, take it straight away.
    const exact = this.time && r.requested_date_status === 'available' ? this.offers.find((o: any) => o.time === this.time && o.start.startsWith(r.requested_date)) : undefined;
    if (exact && this.intent !== 'move') {
      const r2 = await this.chooseSlot(exact);
      return this.awaiting === 'name' ? { say: this.p.free(exact.spoken) + r2.say } : r2;
    }
    const day = dayLabel(this.offers[0]);
    const times = this.offers.map((o: any) => o.time).join(', ');
    if (r.requested_date_status !== 'available') {
      const status = (this.p.status as Record<string, string>)[r.requested_date_status] ?? r.requested_date_status;
      return { say: this.p.closedOffers(status, day, times) };
    }
    return { say: this.p.offers(day, times) };
  }

  private chosen?: any;
  private async chooseSlot(slot: any): Promise<{ say: string }> {
    this.chosen = slot;
    if (!this.name) { this.awaiting = 'name'; return { say: this.p.askName }; }
    return this.book();
  }

  private async book(): Promise<{ say: string }> {
    const r = await this.tool('book_appointment', { services: this.services, start: this.chosen.start, customer_name: this.name, ...(this.party ? { party_size: this.party } : {}) });
    if (!r.ok) {
      if (r.error === 'slot_not_available' && r.alternatives?.length) {
        this.offers = r.alternatives;
        this.awaiting = 'pick';
        return { say: this.p.offers(dayLabel(this.offers[0]), this.offers.map((o: any) => o.time).join(', ')) };
      }
      this.awaiting = 'none';
      return { say: `${r.message ?? r.error}` };
    }
    this.bookingId = r.booking_id;
    const said = r.party_size ? this.p.bookedTable(r.spoken, r.party_size) : this.p.booked(r.services, r.spoken, r.price ? `${r.price_from ? this.p.from : ''}${r.price}` : '').replace(/, \.$/, '.');
    return { say: said + (await this.confirm()) };
  }

  private async confirm(phone?: string): Promise<string> {
    const r = await this.tool('send_confirmation', { booking_id: this.bookingId, ...(phone ? { phone } : {}) });
    if (r.ok) { this.awaiting = 'none'; this.reset(); return this.p.sent(r.channel === 'whatsapp' ? 'WhatsApp' : 'SMS', r.to_last_digits) + this.p.anythingElse; }
    if (r.error === 'need_phone_number') { this.awaiting = 'confirm_phone'; return this.p.askPhone; }
    this.awaiting = 'none';
    return this.p.anythingElse;
  }

  private reset(): void {
    this.intent = undefined;
    this.services = [];
    this.party = this.meal = undefined;
    this.date = this.time = this.part = undefined;
    this.offers = [];
    this.chosen = undefined;
  }

  private async handlePhone(phone: string): Promise<{ say: string }> {
    if (this.awaiting === 'confirm_phone') return { say: (await this.confirm(phone)).trim() };
    if (this.awaiting === 'callback') {
      const r = await this.tool('take_message', { message: this.messageText, caller_name: this.name, callback_number: phone, ...(this.urgent ? { urgent: true } : {}) });
      this.awaiting = 'none';
      return { say: (r.ok ? this.p.messageTaken : '') + this.p.anythingElse };
    }
    // find_phone
    return this.intent === 'move' ? this.startMove(phone) : this.startCancel(phone);
  }

  private async startCancel(phone?: string, bookingId?: string): Promise<{ say: string }> {
    this.intent = 'cancel';
    const r = await this.tool('cancel_or_move_appointment', { action: 'cancel', ...(phone ? { customer_phone: phone } : {}), ...(bookingId ? { booking_id: bookingId } : {}) });
    if (r.ok) {
      this.bookingId = r.booking_id;
      const said = this.p.cancelled(r.spoken) + (r.late_notice ? this.p.lateNote : '');
      await this.tool('send_confirmation', { booking_id: r.booking_id, ...(phone ? { phone } : {}) });
      this.awaiting = 'none';
      this.reset();
      return { say: said + this.p.anythingElse };
    }
    if (r.error === 'multiple_bookings') {
      this.bookings = r.bookings;
      this.awaiting = 'which_booking';
      this.offers = r.bookings;
      return { say: this.p.which(r.bookings.map((b: any) => `${b.services} ${b.spoken}`).join('; ')) };
    }
    if (r.error === 'need_identification') { this.awaiting = 'find_phone'; return { say: this.p.askPhoneFind }; }
    this.awaiting = 'find_phone';
    return { say: this.p.notFound };
  }

  private async startMove(phone?: string): Promise<{ say: string }> {
    this.intent = 'move';
    const r = await this.tool('cancel_or_move_appointment', { action: 'find', ...(phone ? { customer_phone: phone } : {}) });
    if (!r.ok && r.error === 'need_identification') { this.awaiting = 'find_phone'; return { say: this.p.askPhoneFind }; }
    if (!r.ok || !r.bookings?.length) { this.awaiting = 'find_phone'; return { say: this.p.notFound }; }
    this.bookings = r.bookings.map((b: any) => ({ ...b, service_ids: this.idsFor(b.services) }));
    if (r.bookings[0].party_size) this.party = r.bookings[0].party_size;
    this.bookingId = r.bookings[0].booking_id;
    this.awaiting = 'move_date';
    this.offers = [];
    return { say: this.p.moveWhen(r.bookings[0].spoken) };
  }

  private idsFor(spokenServices: string): string[] {
    return matchServices(this.cfg, spokenServices.replace(/\+/g, ' y '));
  }

  private async doMove(slot: any): Promise<{ say: string }> {
    const r = await this.tool('cancel_or_move_appointment', { action: 'move', booking_id: this.bookingId, new_start: slot.start });
    if (!r.ok) return { say: r.message ?? r.error };
    await this.tool('send_confirmation', { booking_id: r.booking_id });
    this.awaiting = 'none';
    const said = this.p.moved(r.previous, r.spoken);
    this.reset();
    return { say: said + this.p.anythingElse };
  }

  private async startHuman(reason?: string): Promise<{ say: string; end?: boolean }> {
    this.intent = 'human';
    this.urgent = reason === this.p.urgentReason;
    const r = await this.tool('transfer_to_human', { reason: reason ?? this.p.humanReason });
    if (r.transfer) return { say: this.p.transferring, end: true };
    this.awaiting = 'message';
    return { say: this.p.askMessage };
  }

  private async saveMessage(text: string): Promise<{ say: string }> {
    this.messageText = text;
    const r = await this.tool('take_message', { message: text, caller_name: this.name, ...(this.urgent ? { urgent: true } : {}) });
    if (r.error === 'need_callback_number') { this.awaiting = 'callback'; return { say: this.p.askCallback.trim() }; }
    this.awaiting = 'none';
    return { say: this.p.messageTaken + this.p.anythingElse };
  }

  /** Answers from the config: hours, address, prices. */
  private faq(s: string): string | undefined {
    const cfg = this.cfg;
    if (W.hours.test(s)) {
      const names = this.p.days;
      const parts = (Object.keys(names) as (keyof typeof names)[]).map((k) => {
        const iv = cfg.hours.regular[k];
        return `${names[k]} ${iv.length ? iv.map(([a, b]) => `${a}-${b}`).join(' / ') : this.p.closedWord}`;
      });
      return this.p.hours(parts.join(', '));
    }
    if (W.address.test(s)) {
      const a = cfg.business.address;
      return this.p.address(`${a.street}, ${a.city}`);
    }
    if (W.price.test(s)) {
      const ids = matchServices(cfg, s);
      const list = ids.length ? ids : cfg.services.slice(0, 3).map((x) => x.id);
      return this.p.price(list.map((id) => {
        const r = resolveServices(cfg, [id])!;
        const total = r.services.reduce((x, y) => x + y.price, 0) - r.discount;
        const combo = cfg.combos?.find((c) => c.id === id);
        const label = combo ? serviceName(combo, this.lang, cfg) : serviceName(r.services[0], this.lang, cfg);
        return `${label}: ${formatPrice(total, cfg)}`;
      }).join(', '));
    }
    for (const f of cfg.faqs) {
      const keywords = normalize(f.q).replace(/[¿?]/g, '').split(' ').filter((w) => w.length > 4);
      if (keywords.length && keywords.filter((k) => s.includes(k)).length >= Math.min(2, keywords.length)) return f.a;
    }
    return undefined;
  }
}
