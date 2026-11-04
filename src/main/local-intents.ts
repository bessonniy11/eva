export function answerLocalDateTime(
  input: string,
  timeZone: string,
  now: Date = new Date(),
): string | undefined {
  const normalized = input.replace(/\s+/g, ' ').trim().toLocaleLowerCase('ru-RU');
  const asksTime = isTimeQuery(normalized);
  const asksDate = isDateQuery(normalized);
  if (!asksTime && !asksDate) return undefined;

  const russian = /[а-яё]/iu.test(normalized);
  const locale = russian ? 'ru-RU' : 'en-US';
  const parts: string[] = [];
  if (asksTime) {
    const time = new Intl.DateTimeFormat(locale, {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(now);
    parts.push(russian ? `Сейчас ${time}` : `It is ${time}`);
  }
  if (asksDate) {
    const date = new Intl.DateTimeFormat(locale, {
      timeZone,
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(now);
    parts.push(russian ? `Сегодня ${date}` : `Today is ${date}`);
  }
  return `${parts.join('. ')}.`;
}

function isTimeQuery(text: string): boolean {
  return /^(?:скажи[, ]+)?(?:который(?:\s+сейчас)?\s+час|сколько(?:\s+сейчас)?\s+времени|какое\s+сейчас\s+время|время\s+сейчас)[?!.]*$/iu.test(text) ||
    /^(?:what(?:'s|\s+is)\s+the\s+time|what\s+time\s+is\s+it)[?!.]*$/iu.test(text);
}

function isDateQuery(text: string): boolean {
  return /^(?:скажи[, ]+)?(?:какое(?:\s+сегодня|\s+сейчас)?\s+число|какое\s+число\s+сегодня|какая(?:\s+сегодня)?\s+дата|какая\s+дата\s+сегодня)[?!.]*$/iu.test(text) ||
    /^(?:what(?:'s|\s+is)\s+(?:the\s+)?date(?:\s+today)?|what\s+date\s+is\s+it)[?!.]*$/iu.test(text);
}
