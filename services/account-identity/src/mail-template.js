import {webClientLink} from './security.js';
// C232 v2.0: "Thông Thiên Lộ" web-matched transactional mail — jade sky, gold filigree frame, parchment cards.
// Still no external assets, tracking or user-supplied markup: ornaments are pure text/table CSS.
export const mailPalette = Object.freeze({
  background: '#CDE6DB', header: '#103D34', headerText: '#FAF8F0', gold: '#D9BD79',
  surface: '#FAF8F0', text: '#173C34', muted: '#496257', border: '#CBD8CE',
  button: '#176B51', buttonText: '#FFFFFF', link: '#146347',
  warningSurface: '#FFF0EA', warningText: '#8B332B', noticeSurface: '#E8F0E8',
  parchment: '#F6EBCB', goldDeep: '#B8913A', goldLight: '#EFD994', headerDeep: '#0B2F28', footerText: '#CFE3D8'
});

const messages = {
  reset_password: {
    subject:'Thông Thiên Lộ — Đặt lại mật khẩu', category:'BẢO VỆ TÀI KHOẢN',
    title:'Đặt lại mật khẩu', action:'ĐẶT MẬT KHẨU MỚI',
    preheader:'Liên kết đặt lại mật khẩu có hiệu lực 15 phút và chỉ dùng một lần.',
    intro:'Đạo hữu vừa yêu cầu đặt lại mật khẩu tài khoản Thông Thiên Lộ.',
    detail:'Mở liên kết bên dưới và nhập mật khẩu mới hai lần để xác nhận.',
    note:'Mở liên kết không tự đổi mật khẩu. Nếu không yêu cầu, hãy bỏ qua email này và không chia sẻ liên kết.'
  },
  register_email: {
    subject: 'Thông Thiên Lộ — Xác nhận email đăng ký', category: 'KHỞI ĐẦU HÀNH TRÌNH',
    title: 'Xác nhận email của bạn', action: 'XÁC NHẬN EMAIL',
    preheader: 'Xác nhận địa chỉ email để tạo tài khoản Thông Thiên Lộ. Liên kết có hiệu lực tối đa 15 phút.',
    intro: 'Bạn vừa yêu cầu tạo tài khoản Thông Thiên Lộ bằng địa chỉ email này.',
    detail: 'Nhấn nút bên dưới để xác nhận email, sau đó tự đặt tên đăng nhập và mật khẩu trên trang bảo mật của trò chơi.',
    note: 'Tài khoản chỉ được tạo sau khi bạn hoàn tất xác nhận. Mở liên kết chưa tự động tạo tài khoản.'
  },
  verify_legacy_email: {
    subject: 'Thông Thiên Lộ — Xác minh email tài khoản', category: 'BẢO VỆ TÀI KHOẢN',
    title: 'Xác minh email tài khoản', action: 'XÁC MINH EMAIL',
    preheader: 'Hoàn tất xác minh email cho tài khoản đang sử dụng. Bạn cần mật khẩu hiện tại để xác nhận.',
    intro: 'Bạn đã yêu cầu xác minh địa chỉ email cho tài khoản Thông Thiên Lộ đang sử dụng.',
    detail: 'Mở trang xác nhận và nhập mật khẩu hiện tại của tài khoản. Sau khi hoàn tất, quay lại trò chơi để tiếp tục.',
    note: 'Liên kết này chỉ xác minh email. Nó không đặt lại mật khẩu hoặc tạo một tài khoản khác.'
  },
  restore_account: {
    subject:'Thông Thiên Lộ — Khôi phục tài khoản',category:'KHÔI PHỤC TÀI KHOẢN',
    title:'Đạo hữu muốn trở lại?',action:'KHÔI PHỤC TÀI KHOẢN',
    preheader:'Xác nhận email và mật khẩu để hủy yêu cầu xóa trước hạn.',
    intro:'Đạo hữu vừa yêu cầu khôi phục tài khoản đang chờ xóa.',
    detail:'Mở liên kết và nhập mật khẩu hiện tại để gửi yêu cầu cho admin duyệt trước thời hạn trong biên nhận.',
    note:'Mở liên kết chưa tự động khôi phục. Không chia sẻ liên kết hoặc mật khẩu.'
  },
  delete_account: {
    subject: 'Thông Thiên Lộ — Xác nhận yêu cầu xóa tài khoản', category: 'YÊU CẦU XÓA TÀI KHOẢN',
    title: 'Kiểm tra yêu cầu xóa', action: 'XEM YÊU CẦU XÓA',
    preheader: 'Yêu cầu xóa chỉ được tiếp nhận sau khi bạn xác minh và xác nhận bước cuối trên trang bảo mật.',
    intro: 'Tài khoản Thông Thiên Lộ của bạn vừa có yêu cầu xóa tài khoản.',
    detail: 'Nếu đây là yêu cầu của bạn, mở trang bên dưới, nhập mật khẩu hiện tại và chủ động xác nhận bắt đầu thời gian chờ xóa.',
      note: 'Tài khoản trên TẤT CẢ máy chủ có thể khôi phục trước hạn trong biên nhận. Hết hạn không thể khôi phục. Hoàn tất lưu trữ sẽ giải phóng thông tin đăng ký; dữ liệu trò chơi được giữ lại. Việc xóa không tự động hoàn tiền hoặc hủy gói đăng ký trên Google Play.'
  }
};

// Notices that need no secret token: deletion accepted / account archived. Plain-text bodies keep the wording of the previous plain mail.
const notices = {
  deletion_received: {
    subject: 'Thông Thiên Lộ — Đã tiếp nhận yêu cầu xóa', category: 'YÊU CẦU XÓA TÀI KHOẢN',
    title: 'Đã tiếp nhận yêu cầu xóa', action: 'XEM BIÊN NHẬN',
    preheader: 'Tài khoản tạm ngừng hoạt động. Bạn vẫn có thể khôi phục trước hạn ghi trong biên nhận.',
    intro: 'Đạo hữu đã xác nhận yêu cầu xóa. Tài khoản tạm ngừng hoạt động.',
    detail: 'Email và số điện thoại tiếp tục được giữ chỗ trong thời gian chờ. Hết hạn sẽ không thể khôi phục.',
    note: 'Khi hoàn tất lưu trữ, thông tin đăng ký được giải phóng; dữ liệu trò chơi được giữ lại. Xóa không tự hủy đăng ký hoặc hoàn tiền Google Play.',
    secondary: 'Muốn giữ lại tài khoản? Khôi phục bằng email và mật khẩu:'
  },
  account_archived: {
    subject: 'Thông Thiên Lộ — Tài khoản đã được lưu trữ', category: 'HOÀN TẤT LƯU TRỮ',
    title: 'Tài khoản đã được lưu trữ', action: 'XEM BIÊN NHẬN',
    preheader: 'Tài khoản đã lưu trữ và không thể khôi phục. Email và số điện thoại đã được giải phóng.',
    intro: 'Tài khoản của đạo hữu đã được lưu trữ và không thể khôi phục.',
    detail: 'Email và số điện thoại đã được giải phóng. Dữ liệu trò chơi được giữ lại.',
    note: 'Biên nhận lưu thông tin xác nhận việc lưu trữ. Chúng tôi không yêu cầu bạn gửi mật khẩu qua email.'
  }
};

const escape = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const p = mailPalette;
const SERIF = "Georgia,'Times New Roman',serif", SANS = "Arial,'Helvetica Neue',Helvetica,sans-serif";
const formatVN = date => new Intl.DateTimeFormat('vi-VN', {timeZone:'Asia/Ho_Chi_Minh', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'}).format(date) + ' (GMT+7)';

// Gold hairline — ◆ — hairline. Table based so every client draws it at the same height.
const rule = (pad = '0 0 26px') => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" aria-hidden="true"><tr><td style="padding:${pad};"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="43%" valign="middle"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="1" bgcolor="${p.gold}" style="height:1px;line-height:1px;font-size:1px;background-color:${p.gold};">&nbsp;</td></tr></table></td>
<td width="14%" align="center" valign="middle" style="color:${p.goldDeep};font-family:${SERIF};font-size:15px;line-height:15px;">◆</td>
<td width="43%" valign="middle"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="1" bgcolor="${p.gold}" style="height:1px;line-height:1px;font-size:1px;background-color:${p.gold};">&nbsp;</td></tr></table></td>
</tr></table></td></tr></table>`;

const button = (href, label) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:0 0 24px;">
<!--[if mso]><v:roundrect href="${href}" style="height:56px;v-text-anchor:middle;width:320px;" arcsize="50%" strokecolor="${p.gold}" strokeweight="2px" fillcolor="${p.button}"><w:anchorlock xmlns:w="urn:schemas-microsoft-com:office:word"/><center style="color:${p.buttonText};font-family:Arial,sans-serif;font-size:15px;font-weight:bold;letter-spacing:1px;">${label}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><table class="mobile-button" role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:320px;max-width:100%;"><tr><td align="center" bgcolor="${p.button}" style="background-color:${p.button};border:2px solid ${p.gold};border-radius:30px;"><a href="${href}" style="display:block;padding:16px 22px;border:1px solid ${p.header};border-radius:28px;color:${p.buttonText};font-family:${SANS};font-size:15px;line-height:20px;font-weight:bold;letter-spacing:1px;text-decoration:none;text-align:center;">${label}</a></td></tr></table><!--<![endif]-->
</td></tr></table>`;

const infoCard = (label, strong, sub) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;"><tr><td align="center" bgcolor="${p.parchment}" style="padding:16px 20px;background-color:${p.parchment};border:1px solid ${p.gold};border-radius:10px;">
<p style="margin:0 0 4px;color:${p.muted};font-family:${SANS};font-size:11px;line-height:18px;letter-spacing:2px;font-weight:bold;">${label}</p>
<p style="margin:0 0 4px;color:${p.text};font-family:${SERIF};font-size:20px;line-height:28px;font-weight:bold;">${strong}</p>
<p style="margin:0;color:${p.muted};font-family:${SANS};font-size:13px;line-height:21px;">${sub}</p></td></tr></table>`;

const noticeBox = (label, html, danger) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${danger?p.warningSurface:p.noticeSurface}" style="padding:16px 18px;border-left:4px solid ${danger?p.warningText:p.goldDeep};border-radius:0 8px 8px 0;background-color:${danger?p.warningSurface:p.noticeSurface};">
<p style="margin:0 0 6px;color:${danger?p.warningText:p.muted};font-family:${SANS};font-size:11px;line-height:18px;letter-spacing:2px;font-weight:bold;">${label}</p>
<p style="margin:0;color:${danger?p.warningText:p.text};font-family:${SANS};font-size:14px;line-height:24px;">${html}</p></td></tr></table>`;

function layout({subject, preheader, category, title, content, privacyHref, footerLead}) {
  return `<!doctype html>
<html lang="vi" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>${escape(subject)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>body,table,td,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table,td{mso-table-lspace:0pt;mso-table-rspace:0pt}table{border-collapse:collapse!important}a:focus{outline:3px solid #D9BD79;outline-offset:4px}@media only screen and (max-width:620px){.outer-pad{padding:14px 8px!important}.content-pad{padding:28px 20px 26px!important}.brand-pad{padding:30px 18px 26px!important}.brand-name{font-size:34px!important;line-height:42px!important}.mail-title{font-size:26px!important;line-height:34px!important}.mobile-button{width:100%!important}.foot-pad{padding:22px 20px!important}}</style></head>
<body style="margin:0;padding:0;background-color:${p.background};color:${p.text};font-family:${SANS};">
<div aria-hidden="true" style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escape(preheader)}${'&nbsp;&zwnj;'.repeat(40)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${p.background}" style="width:100%;background-color:${p.background};background-image:linear-gradient(180deg,#BFE0D2 0%,#D9ECE3 45%,#CDE6DB 100%);"><tr><td class="outer-pad" align="center" style="padding:36px 16px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:${p.header};border:1px solid ${p.goldDeep};border-radius:14px;"><tr><td style="padding:5px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border:1px solid ${p.gold};border-radius:10px;background-color:${p.surface};">
<tr><td class="brand-pad" align="center" bgcolor="${p.header}" style="padding:34px 36px 30px;background-color:${p.header};background-image:linear-gradient(180deg,#0B2F28 0%,#145244 100%);border-radius:9px 9px 0 0;">
<p aria-hidden="true" style="margin:0 0 12px;color:${p.gold};font-family:${SERIF};font-size:16px;line-height:20px;letter-spacing:6px;">❖ ✦ ◆ ✦ ❖</p>
<p class="brand-name" style="margin:0;color:${p.goldLight};font-family:${SERIF};font-size:42px;line-height:50px;font-weight:bold;font-style:italic;letter-spacing:1px;">Thông Thiên Lộ</p>
<p style="margin:6px 0 20px;color:${p.footerText};font-family:${SERIF};font-size:13px;line-height:20px;font-style:italic;letter-spacing:1px;">Tu tiên không giới hạn · Vạn giới đồng hành</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td align="center" bgcolor="${p.headerDeep}" style="padding:7px 24px;background-color:${p.headerDeep};border:1px solid ${p.gold};border-radius:20px;color:${p.headerText};font-family:${SERIF};font-size:12px;line-height:18px;letter-spacing:2px;font-weight:bold;">${escape(category)}</td></tr></table>
</td></tr>
<tr><td height="3" bgcolor="${p.gold}" style="height:3px;line-height:3px;font-size:1px;background-color:${p.gold};">&nbsp;</td></tr>
<tr><td class="content-pad" bgcolor="${p.surface}" style="padding:38px 40px 32px;background-color:${p.surface};">
<h1 class="mail-title" style="margin:0 0 14px;text-align:center;color:${p.header};font-family:${SERIF};font-size:30px;line-height:40px;font-weight:bold;">${escape(title)}</h1>
${rule()}
${content}
</td></tr>
<tr><td class="foot-pad" align="center" bgcolor="${p.header}" style="padding:26px 40px 28px;background-color:${p.header};border-top:3px solid ${p.gold};border-radius:0 0 9px 9px;">
<p aria-hidden="true" style="margin:0 0 12px;color:${p.gold};font-family:${SERIF};font-size:18px;line-height:22px;">✿</p>
<p style="margin:0 0 12px;color:${p.footerText};font-family:${SANS};font-size:13px;line-height:22px;">${footerLead}</p>
<p style="margin:0 0 12px;color:${p.footerText};font-family:${SANS};font-size:13px;line-height:22px;">Cần hỗ trợ? <a href="mailto:admin@lkvustudio.com" style="color:${p.goldLight};font-weight:bold;text-decoration:underline;">admin@lkvustudio.com</a></p>
<p style="margin:0;color:${p.footerText};font-family:${SANS};font-size:12px;line-height:21px;">Thông báo tài khoản tự động · Thông Thiên Lộ<br><a href="${privacyHref}" style="color:${p.goldLight};text-decoration:underline;">Chính sách quyền riêng tư</a> · CÔNG TY TNHH MTV THÀNH VIÊN LKVU STUDIO</p>
</td></tr></table>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}

function checkUrl(actionUrl, origin, expectedPath, allowLocalHttp, allowedKeys, requireKeys) {
  const url = new URL(actionUrl), fragment = new URLSearchParams(url.hash.slice(1));
  if (url.origin !== origin.origin || url.pathname !== webClientLink(origin, expectedPath).pathname || url.search || url.username || url.password ||
      (url.protocol !== 'https:' && !(allowLocalHttp && url.protocol === 'http:')) ||
      [...fragment.keys()].some(k => !allowedKeys.includes(k)) || !requireKeys(fragment)) throw Error('Invalid mail action URL');
  return url;
}

export function renderAccountMail({purpose, actionUrl, publicOrigin, expiresAt, allowLocalHttp = false}) {
  const copy = messages[purpose];
  if (!copy) throw Error('Unsupported mail purpose');
  const origin = new URL(publicOrigin);
  const url = checkUrl(actionUrl, origin, '/account/confirm', allowLocalHttp, ['purpose','token'], f => f.get('purpose') === purpose && !!f.get('token'));
  const expiry = new Date(expiresAt);
  if (!Number.isFinite(expiry.getTime())) throw Error('Invalid mail expiry');
  const until = formatVN(expiry), href = escape(url.href), deletion = purpose === 'delete_account';
  const privacyUrl = webClientLink(origin, '/account/privacy-policy/').href, privacy = escape(privacyUrl);
  const text = [
    'THÔNG THIÊN LỘ', copy.title, '', copy.intro, copy.detail, '',
    copy.action + ':', url.href, '', 'Hiệu lực đến: ' + until + '. Liên kết dùng một lần, tối đa 15 phút kể từ lúc yêu cầu.',
    '', copy.note, deletion ? 'Mở liên kết trong email chưa tự động xóa tài khoản.' : '', '',
    'Nếu bạn không yêu cầu, hãy bỏ qua thư này. Không chia sẻ liên kết xác nhận.',
    'Chúng tôi không yêu cầu bạn gửi mật khẩu qua email.', '',
    'Hỗ trợ: admin@lkvustudio.com', 'Chính sách quyền riêng tư: ' + privacyUrl
  ].join('\n');
  const content = `<p style="margin:0 0 12px;text-align:center;color:${p.text};font-family:${SANS};font-size:16px;line-height:27px;">${escape(copy.intro)}</p>
<p style="margin:0 0 28px;text-align:center;color:${p.muted};font-family:${SANS};font-size:15px;line-height:26px;">${escape(copy.detail)}</p>
${button(href, escape(copy.action))}
${infoCard('HIỆU LỰC ĐẾN', escape(until), 'Liên kết dùng một lần · tối đa 15 phút kể từ lúc yêu cầu')}
${noticeBox(deletion ? 'LƯU Ý QUAN TRỌNG' : 'LƯU Ý BẢO MẬT', escape(copy.note) + (deletion ? '<br><strong>Mở liên kết chưa tự động xóa tài khoản.</strong>' : ''), deletion)}
<p style="margin:26px 0 8px;color:${p.muted};font-family:${SANS};font-size:13px;line-height:22px;">Nếu nút không hoạt động, sao chép toàn bộ liên kết này vào trình duyệt:</p>
<p style="margin:0;word-break:break-all;overflow-wrap:anywhere;font-family:${SANS};font-size:12px;line-height:21px;"><a href="${href}" style="color:${p.link};text-decoration:underline;word-break:break-all;">${href}</a></p>`;
  const html = layout({subject: copy.subject, preheader: copy.preheader, category: copy.category, title: copy.title, content, privacyHref: privacy,
    footerLead: 'Nếu bạn không yêu cầu, hãy bỏ qua thư này. Không chia sẻ liên kết xác nhận. Chúng tôi không yêu cầu bạn gửi mật khẩu qua email.'});
  return {subject: copy.subject, text, html};
}

// event: 'deletion_received' | 'account_archived'. receiptUrl carries only #receipt=…; restoreUrl is the plain restore page.
export function renderDeletionNotice({event, receiptUrl, publicOrigin, restoreUntil, allowLocalHttp = false}) {
  const copy = notices[event];
  if (!copy) throw Error('Unsupported notice event');
  const origin = new URL(publicOrigin), received = event === 'deletion_received';
  const url = checkUrl(receiptUrl, origin, '/account/confirm', allowLocalHttp, ['receipt'], f => !!f.get('receipt'));
  const restore = webClientLink(origin, '/account/confirm'); restore.hash = 'restore=1';
  let until = '';
  if (received) {
    const d = new Date(restoreUntil);
    if (!Number.isFinite(d.getTime())) throw Error('Invalid mail expiry');
    until = formatVN(d);
  }
  const href = escape(url.href), restoreHref = escape(restore.href);
  const privacyUrl = webClientLink(origin, '/account/privacy-policy/').href;
  const text = [
    'THÔNG THIÊN LỘ', copy.title, '', copy.intro, copy.detail, '',
    received ? 'Hạn khôi phục: ' + until + '.' : '', copy.note, '',
    copy.action + ': ' + url.href,
    received ? copy.secondary + ' ' + restore.href : '', '',
    'Hỗ trợ: admin@lkvustudio.com', 'Chính sách quyền riêng tư: ' + privacyUrl
  ].join('\n');
  const content = `<p style="margin:0 0 12px;text-align:center;color:${p.text};font-family:${SANS};font-size:16px;line-height:27px;">${escape(copy.intro)}</p>
<p style="margin:0 0 28px;text-align:center;color:${p.muted};font-family:${SANS};font-size:15px;line-height:26px;">${escape(copy.detail)}</p>
${received ? infoCard('HẠN KHÔI PHỤC', escape(until), 'Sau mốc này tài khoản không thể khôi phục') : ''}
${button(href, escape(copy.action))}
${noticeBox(received ? 'LƯU Ý QUAN TRỌNG' : 'GHI NHỚ', escape(copy.note), received)}
${received ? `<p style="margin:26px 0 8px;text-align:center;color:${p.muted};font-family:${SANS};font-size:13px;line-height:22px;">${escape(copy.secondary)}</p>
<p style="margin:0;text-align:center;font-family:${SANS};font-size:13px;line-height:21px;"><a href="${restoreHref}" style="color:${p.link};font-weight:bold;text-decoration:underline;">Khôi phục tài khoản</a></p>` : ''}`;
  const html = layout({subject: copy.subject, preheader: copy.preheader, category: copy.category, title: copy.title, content, privacyHref: escape(privacyUrl),
    footerLead: 'Không chia sẻ biên nhận hoặc mật khẩu. Chúng tôi không yêu cầu bạn gửi mật khẩu qua email.'});
  return {subject: copy.subject, text, html};
}
