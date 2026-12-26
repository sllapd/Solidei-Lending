// Vercel serverless function: POST /api/order
// Приймає замовлення з сайту, видає номер замовлення і шле повідомлення адміну в Telegram-бот.
// Змінні оточення у Vercel (Settings → Environment Variables):
//   TELEGRAM_BOT_TOKEN — токен бота від @BotFather
//   TELEGRAM_CHAT_ID   — ваш chat id (кому приходять замовлення); кілька — через кому
const crypto = require('crypto');

const s = (v, max) => String(v ?? '').trim().slice(0, max);

// ПІБ: щонайменше три слова, без ініціалів (та сама перевірка в index.html)
const isFullName = v => {
  const parts = v.trim().split(/\s+/);
  return parts.length >= 3 && parts.every(p => /^\p{L}[\p{L}'’ʼ`-]*\p{L}$/u.test(p));
};

// Короткий номер: SL- + 4 символи часу (хвилини) + 2 випадкові = напр. SL-B7KQ4M.
// Без схожих символів 0/O, 1/I/L — номер легко продиктувати по телефону.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function makeOrderNumber() {
  let n = Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 60000);
  let time = '';
  for (let i = 0; i < 4; i++) {
    time = ALPHABET[n % ALPHABET.length] + time;
    n = Math.floor(n / ALPHABET.length);
  }
  let rnd = '';
  for (let i = 0; i < 2; i++) rnd += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `SL-${time}${rnd}`;
}

const kyivTime = () =>
  new Date().toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }

  let d = req.body;
  if (typeof d === 'string') {
    try {
      d = JSON.parse(d);
    } catch {
      return res.status(400).json({ ok: false, error: 'bad_json' });
    }
  }
  if (!d || typeof d !== 'object') {
    return res.status(400).json({ ok: false, error: 'bad_json' });
  }

  // honeypot: боти заповнюють приховане поле — відповідаємо «ок», але нічого не шлемо
  if (d.website) return res.status(200).json({ ok: true });

  const items = Array.isArray(d.items) ? d.items.slice(0, 20) : [];
  const name = s(d.name, 120);
  const phone = s(d.phone, 30);
  const city = s(d.city, 80);
  const np = s(d.np, 120);

  if (!items.length || !isFullName(name) || phone.replace(/\D/g, '').length < 10 || !city || !np) {
    return res.status(400).json({ ok: false, error: 'invalid' });
  }

  const orderNumber = makeOrderNumber(); // номер завжди видає сервер

  let calcTotal = 0;
  let pcs = 0;
  const lines = items.map(i => {
    const qty = Math.min(99, Math.max(1, Math.floor(+i.qty) || 1));
    const price = Math.max(0, +i.price || 0);
    const sum = Math.round(price * qty);
    calcTotal += sum;
    pcs += qty;
    return `• ${s(i.name, 100)} × ${qty} = ${sum} грн`;
  });

  const utm = d.utm && typeof d.utm === 'object' ? d.utm : {};
  const source = [utm.utm_source, utm.utm_campaign, utm.utm_content].map(v => s(v, 100)).filter(Boolean).join(' / ');

  const carrier = s(d.carrier, 40) || 'Нова Пошта';
  const note = s(d.note, 500);
  const text = [
    [`🛒 Нове замовлення ${orderNumber} — Solidei Shop`, ...lines, `Разом: ${calcTotal} грн (${pcs} шт)`],
    [
      `Номер замовлення: ${orderNumber}`,
      `ПІБ: ${name}`,
      `Телефон: ${phone}`,
      `Місто: ${city}`,
      `${carrier}: ${np}`,
      `Оплата: ${s(d.pay, 40) || 'Не вказано'}`,
      note && `Коментар: ${note}`
    ],
    [`Час: ${kyivTime()}`, source && `Джерело: ${source}`]
  ].map(block => block.filter(Boolean).join('\n')).join('\n\n');

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatIds = String(process.env.TELEGRAM_CHAT_ID || '').split(',').map(v => v.trim()).filter(Boolean);

  if (!token || !chatIds.length) {
    return res.status(500).json({ ok: false, error: 'missing_env' });
  }

  try {
    const results = await Promise.all(chatIds.map(async chatId => {
      const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text })
      });
      const data = await tgRes.json().catch(() => ({}));
      return tgRes.ok && data.ok ? null : (data.description || 'telegram_error');
    }));

    // достатньо, щоб повідомлення дійшло хоча б одному адміну
    if (results.every(Boolean)) {
      return res.status(502).json({ ok: false, error: results[0] });
    }

    return res.status(200).json({ ok: true, orderNumber });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'fetch_failed' });
  }
};
