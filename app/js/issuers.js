// Voucher issuers. balanceUrl = the issuer's official public balance-check page (opened in a new tab).
export const ISSUERS = [
  { id: 'buyme', name: 'BuyMe', color: '#e6007e', balanceUrl: 'https://buyme.co.il/', hint: 'ב-BuyMe: הדביקו את הקוד ובחרו תאריך תפוגה' },
  { id: 'htz', name: 'הייטקזון (HTZ)', color: '#1f6feb', balanceUrl: 'https://htz.mltp.co.il/', hint: 'דף מולטיפס של הייטקזון: הדביקו את הקוד וסמנו "אני לא רובוט"' },
  { id: 'dreamcard', name: 'דרים קארד', color: '#8e44ad', balanceUrl: 'https://www.dcgift.co.il/יתרותווים', hint: '' },
  { id: 'tavhazahav', name: 'תו הזהב', color: '#c99a06', balanceUrl: 'https://tavhazahav.shufersal.co.il/', hint: '' },
  { id: 'max', name: 'Max Gift', color: '#00a19a', balanceUrl: 'https://www.max.co.il/gift-card-transactions/main', hint: '' },
  { id: 'isracard', name: 'ישראכרט גיפט', color: '#0b4ea2', balanceUrl: 'https://service.isracard.co.il/isracard/externals?reqName=HatzagatYitratKartisMatana_910', hint: '' },
  { id: 'swish', name: 'Swish / נופשונית', color: '#ff6b00', balanceUrl: 'https://swish.co.il/home/balance-inquiry', hint: '' },
  { id: 'multipass', name: 'מולטיפס', color: '#2e7d32', balanceUrl: 'https://multipass.co.il/GetBalance', hint: '' },
  { id: 'tavplus', name: 'תו פלוס', color: '#d81b60', balanceUrl: null, hint: '' },
  { id: 'other', name: 'אחר', color: '#607d8b', balanceUrl: null, hint: '' },
];

const BY_ID = Object.fromEntries(ISSUERS.map((i) => [i.id, i]));
export const issuerById = (id) => BY_ID[id] || BY_ID.other;
