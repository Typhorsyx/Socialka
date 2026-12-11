'use strict';
// Ведро токенов на одно соединение: burst — запас, perSecond — скорость восстановления.
// take() возвращает 'ok', 'drop' (сообщение пропущено) или 'close' (слишком долго шлёт сверх лимита).
function createRateBucket({ burst = 300, perSecond = 50, maxDrops = 200, now = Date.now } = {}) {
  let tokens = burst;
  let last = now();
  let drops = 0;
  let lastWarn = 0;
  return {
    take() {
      const current = now();
      tokens = Math.min(burst, tokens + ((current - last) / 1000) * perSecond);
      last = current;
      if (tokens >= 1) {
        tokens -= 1;
        if (tokens > burst / 2) drops = 0;
        return 'ok';
      }
      drops += 1;
      return drops > maxDrops ? 'close' : 'drop';
    },
    shouldWarn() {
      const current = now();
      if (current - lastWarn < 2000) return false;
      lastWarn = current;
      return true;
    }
  };
}

module.exports = { createRateBucket };
