// Shared HTML frame for every automated site mail: brand header band, white card with
// heading, optional facts table, a centred CTA button, a left-ruled notice box and a footer.
// Table layout and inline CSS keep it readable in webmail and desktop clients; one media
// query narrows padding on phones. Callers still send their own plain-text alternative.

const COLOR = {
  // Same palette as the Supabase Auth templates in supabase/templates/.
  page: '#f4f1e9', band: '#08201e', bandText: '#ffffff', tagline: '#d6f26d', accent: '#35796f',
  ink: '#08201e', body: '#435c56', muted: '#64726a', line: '#d9ded5',
  button: '#246d62', buttonText: '#ffffff', noticeBg: '#eaf5ee', noticeRule: '#35796f',
  warnBg: '#fff6e0', warnRule: '#d99a1e',
};
const FONT = "'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',Arial,sans-serif";

/**
 * Escape text for HTML. The ampersand is written as the numeric reference &#38;: some
 * webmail sanitizers strip unknown entity names, turning "R&amp;BD" into "R&;BD".
 */
export const esc = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&#38;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;' })[c]!);
const lines = (value: string) => esc(value).replace(/\r?\n/g, '<br>');

export type EmailLayout = {
  /** Hidden inbox preview text. */
  preheader?: string;
  tagline?: string;
  organization?: string;
  eyebrow?: string;
  heading: string;
  /** Shown above everything as a highlighted box (e.g. test-mail warning). */
  alert?: string;
  paragraphs: string[];
  facts?: Array<[string, string]>;
  /** Paragraphs after the facts table. */
  after?: string[];
  cta?: { label: string; href: string };
  notice?: { title: string; body: string };
  footer?: string[];
  /** Footer link (e.g. unsubscribe). */
  footerLink?: { label: string; href: string };
};

const paragraph = (text: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.75;color:${COLOR.body};word-break:keep-all">${lines(text)}</p>`;

export function renderEmailHtml(m: EmailLayout): string {
  const tagline = m.tagline ?? 'TVET CO-R&BD CONFERENCE';
  const organization = m.organization ?? 'TVET Co-R&BD 조직위원회';
  const alert = m.alert ? `<tr><td class="px" style="padding:0 40px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${COLOR.warnBg};border-left:4px solid ${COLOR.warnRule};padding:12px 16px;font-size:13px;line-height:1.6;color:${COLOR.ink}">${lines(m.alert)}</td></tr></table></td></tr>` : '';
  const facts = m.facts?.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;border-top:1px solid ${COLOR.line}">`
    + m.facts.map(([label, value]) => `<tr><td class="fact-label" valign="top" style="padding:10px 12px 10px 0;border-bottom:1px solid ${COLOR.line};width:96px;font-size:13px;line-height:1.6;color:${COLOR.muted};white-space:nowrap">${esc(label)}</td>`
      + `<td valign="top" style="padding:10px 0;border-bottom:1px solid ${COLOR.line};font-size:14px;line-height:1.6;color:${COLOR.ink};word-break:break-word">${lines(value)}</td></tr>`).join('')
    + '</table>' : '';
  const cta = m.cta ? `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:12px auto 28px"><tr><td align="center" bgcolor="${COLOR.button}" style="border-radius:8px;background:${COLOR.button}">`
    + `<a href="${esc(m.cta.href)}" target="_blank" style="display:inline-block;padding:15px 36px;font-family:${FONT};font-size:16px;font-weight:700;line-height:1.2;color:${COLOR.buttonText};text-decoration:none;border-radius:8px">${esc(m.cta.label)}</a></td></tr></table>` : '';
  const notice = m.notice ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px"><tr><td style="background:${COLOR.noticeBg};border-left:4px solid ${COLOR.noticeRule};padding:16px 20px">`
    + `<p style="margin:0 0 6px;font-size:14px;font-weight:700;line-height:1.5;color:${COLOR.ink}">${esc(m.notice.title)}</p>`
    + `<p style="margin:0;font-size:13px;line-height:1.7;color:${COLOR.body}">${lines(m.notice.body)}</p></td></tr></table>` : '';
  const footer = (m.footer ?? []).map(text => `<p style="margin:0 0 6px;font-size:12px;line-height:1.6;color:${COLOR.muted}">${lines(text)}</p>`).join('')
    + (m.footerLink ? `<p style="margin:0 0 6px;font-size:12px;line-height:1.6"><a href="${esc(m.footerLink.href)}" target="_blank" style="color:${COLOR.button};text-decoration:underline">${esc(m.footerLink.label)}</a></p>` : '');
  return '<!doctype html><html lang="ko"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light"><title>${esc(m.heading)}</title>`
    + '<style>@media only screen and (max-width:620px){.card{width:100%!important}.px{padding-left:22px!important;padding-right:22px!important}'
    + '.band{padding:22px!important}.h1{font-size:22px!important}.fact-label{width:72px!important;white-space:normal!important}}</style></head>'
    + `<body style="margin:0;padding:0;background:${COLOR.page};-webkit-text-size-adjust:100%">`
    + (m.preheader ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(m.preheader)}</div>` : '')
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLOR.page}"><tr><td align="center" style="padding:24px 12px">`
    + `<table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%;background:#ffffff;border:1px solid ${COLOR.line};border-radius:12px;border-collapse:separate;overflow:hidden;font-family:${FONT}">`
    + `<tr><td class="band" bgcolor="${COLOR.band}" style="background:${COLOR.band};padding:26px 40px;border-radius:12px 12px 0 0">`
    + `<p style="margin:0 0 6px;font-size:12px;letter-spacing:2px;line-height:1.4;color:${COLOR.tagline};font-weight:700">${esc(tagline)}</p>`
    + `<p style="margin:0;font-size:20px;line-height:1.4;color:${COLOR.bandText};font-weight:700">${esc(organization)}</p></td></tr>`
    + '<tr><td style="height:32px;line-height:32px;font-size:0">&#160;</td></tr>' + alert
    + `<tr><td class="px" style="padding:0 40px">`
    + `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="width:44px;height:4px;background:${COLOR.accent};font-size:0;line-height:0">&#160;</td></tr></table>`
    + (m.eyebrow ? `<p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:${COLOR.muted}">${esc(m.eyebrow)}</p>` : '')
    + `<h1 class="h1" style="margin:${m.eyebrow ? '6px' : '18px'} 0 18px;font-size:26px;line-height:1.35;font-weight:700;color:${COLOR.ink};word-break:keep-all">${esc(m.heading)}</h1>`
    + m.paragraphs.map(paragraph).join('') + facts + (m.after ?? []).map(paragraph).join('') + cta + notice
    + '</td></tr>'
    + `<tr><td class="px" style="padding:24px 40px 32px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid ${COLOR.line};padding-top:18px">`
    + footer + `<p style="margin:0;font-size:12px;line-height:1.6;color:${COLOR.muted}">${esc(organization)} · <a href="https://co-rnbd.org" target="_blank" style="color:${COLOR.muted}">https://co-rnbd.org</a></p>`
    + '</td></tr></table></td></tr></table></td></tr></table></body></html>';
}
