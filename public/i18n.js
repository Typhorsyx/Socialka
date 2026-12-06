// Translations (Ukrainian, English, Russian). The English text is the key: t('Join room') returns
// the text in the chosen language and falls back to the English key when a translation is missing.
// Static HTML is translated through data-i18n (text) and data-i18n-attr="placeholder,aria-label".
'use strict';

const I18N_LANGUAGES = ['uk', 'en', 'ru'];
const I18N_STORAGE_KEY = 'socialka-language';

const I18N_PLURALS = {
  participants: {
    en: ['{n} participant', '{n} participants'],
    uk: ['{n} учасник', '{n} учасники', '{n} учасників'],
    ru: ['{n} участник', '{n} участника', '{n} участников']
  },
  tracks: {
    en: ['{n} track', '{n} tracks'],
    uk: ['{n} трек', '{n} треки', '{n} треків'],
    ru: ['{n} трек', '{n} трека', '{n} треков']
  },
  files: {
    en: ['{n} file', '{n} files'],
    uk: ['{n} файл', '{n} файли', '{n} файлів'],
    ru: ['{n} файл', '{n} файла', '{n} файлов']
  }
};

const I18N_DICTIONARY = {
  uk: {
    '+ Queue': '+ У чергу',
    '2 participants': '2 учасники',
    '3 participants': '3 учасники',
    '4 participants': '4 учасники',
    'Access': 'Доступ',
    'Add a track to the queue first.': 'Спершу додайте трек до черги.',
    'Add music files': 'Додати музику',
    'Add {name} to the queue': 'Додати «{name}» до черги',
    'Files added: {added} of {n}.': 'Додано файлів: {added} з {n}.',
    'Adding {i} of {n}: {name}': 'Додаємо {i} з {n}: {name}',
    'Advanced': 'Додатково',
    'Allow background work': 'Дозволити роботу у фоні',
    'Allow background work to help keep calls active.': 'Дозвольте роботу у фоні, щоб дзвінок не переривався.',
    'Audio': 'Звук',
    'Audio device selection is not available in this browser.': 'У цьому браузері вибір аудіопристроїв недоступний.',
    'Become DJ': 'Стати діджеєм',
    'Calls and music are sent directly between participants.': 'Дзвінки й музика йдуть напряму між учасниками.',
    'Clear': 'Очистити',
    'Close room settings': 'Закрити налаштування кімнати',
    'Close settings': 'Закрити налаштування',
    'Code': 'Код',
    'Connection log': 'Журнал з’єднання',
    'Copy code': 'Копіювати код',
    'Copy invite link': 'Копіювати запрошення',
    'Copy log': 'Копіювати журнал',
    'Could not access the microphone. Check your device and try again.': 'Не вдалося отримати доступ до мікрофона. Перевірте пристрій і спробуйте ще раз.',
    'Could not change speaker. The current output is still in use.': 'Не вдалося змінити динамік. Далі використовується поточний.',
    'Could not copy the log.': 'Не вдалося скопіювати журнал.',
    'Could not copy. Please copy it manually.': 'Не вдалося скопіювати. Скопіюйте вручну.',
    'Could not delete the file.': 'Не вдалося видалити файл.',
    'Could not list audio devices. Check browser permissions and try again.': 'Не вдалося отримати список аудіопристроїв. Перевірте дозволи браузера й спробуйте ще раз.',
    'Could not open the music library.': 'Не вдалося відкрити музичну бібліотеку.',
    'Could not read the file.': 'Не вдалося прочитати файл.',
    'Could not restore the saved speaker. Using the system output.': 'Не вдалося повернути збережений динамік. Використовується системний.',
    'Could not save the file.': 'Не вдалося зберегти файл.',
    'Could not start playback.': 'Не вдалося запустити відтворення.',
    'Could not start the music engine.': 'Не вдалося запустити музичний модуль.',
    'Could not switch audio mode. Keeping the current microphone.': 'Не вдалося змінити режим звуку. Залишається поточний мікрофон.',
    'Could not switch microphone. The current microphone is still in use.': 'Не вдалося змінити мікрофон. Далі використовується поточний.',
    'Create a private room or join by code.': 'Створіть приватну кімнату або приєднайтеся за кодом.',
    'Create room': 'Створити кімнату',
    'DJ: {name}': 'Діджей: {name}',
    'Delete': 'Видалити',
    'Delete {name} from the library': 'Видалити «{name}» з бібліотеки',
    'Friends join with the code or the invite link. Sound goes directly between you.': 'Друзі приєднуються за кодом або посиланням-запрошенням. Звук іде напряму між вами.',
    'Guest': 'Гість',
    'High quality': 'Висока якість',
    'Host': 'Господар',
    'If words get cut off or the sound crackles, choose Stable.': 'Якщо слова обрізаються або звук тріщить, оберіть «Стабільно».',
    'In the call': 'У дзвінку',
    'Invite friends': 'Запросіть друзів',
    'Invite link copied.': 'Запрошення скопійовано.',
    'Join my Socialka room': 'Приєднуйся до моєї кімнати в Socialka',
    'Join room': 'Приєднатися',
    'KB': 'КБ',
    'Keep the screen on for the best audio. Your phone may stop the microphone when the screen is off.': 'Не вимикайте екран, щоб звук був кращим. Коли екран погашений, телефон може вимкнути мікрофон.',
    'Language': 'Мова',
    'Leave blank to keep current password': 'Залиште порожнім, щоб не міняти пароль',
    'Leave call': 'Вийти',
    'Level for everyone': 'Гучність для всіх',
    'Library': 'Бібліотека',
    'Lock room (prevent new participants)': 'Закрити кімнату (нові учасники не зможуть зайти)',
    'Locked to new participants': 'Закрита для нових учасників',
    'Log copied.': 'Журнал скопійовано.',
    'MB': 'МБ',
    'Microphone': 'Мікрофон',
    'Microphone access was denied. Allow microphone access and try again.': 'Доступ до мікрофона заборонено. Дозвольте доступ і спробуйте ще раз.',
    'Microphone muted': 'Мікрофон вимкнено',
    'Microphone names appear after microphone permission is granted.': 'Назви мікрофонів з’являться після того, як ви дозволите доступ до мікрофона.',
    'Microphone recovery failed. Check microphone permission and device settings.': 'Не вдалося відновити мікрофон. Перевірте дозвіл і налаштування пристрою.',
    'Missing file': 'Файл не знайдено',
    'More options': 'Додаткові параметри',
    'Music': 'Музика',
    'Music level sent to everyone': 'Гучність музики для всіх',
    'Music volume': 'Гучність музики',
    'Music volume (only for you)': 'Гучність музики (тільки для вас)',
    'Mute': 'Вимкнути мікрофон',
    'Next': 'Далі',
    'No DJ': 'Без діджея',
    'No files yet. Files stay on this device.': 'Файлів ще немає. Вони зберігаються лише на цьому пристрої.',
    'No microphone devices are available.': 'Немає доступних мікрофонів.',
    'No password': 'Без пароля',
    'No speaker devices are available; using the system default.': 'Немає доступних динаміків; використовується системний.',
    'Nobody is the DJ. Become the DJ to play music for everyone.': 'Діджея немає. Станьте діджеєм, щоб увімкнути музику для всіх.',
    'Not enough storage space.': 'Недостатньо місця для зберігання.',
    'Not now': 'Не зараз',
    'Open to new participants': 'Відкрита для нових учасників',
    'Participant limit': 'Ліміт учасників',
    'Participants': 'Учасники',
    'Password': 'Пароль',
    'Password protected': 'Захищена паролем',
    'Pause': 'Пауза',
    'Paused': 'Пауза',
    'Paused: {title}': 'Пауза: {title}',
    'Play': 'Грати',
    'Play {name} now': 'Увімкнути «{name}» зараз',
    'Playback buffer': 'Буфер відтворення',
    'Playing': 'Грає',
    'Playing: {title}': 'Грає: {title}',
    'Prev': 'Назад',
    'Private voice room': 'Приватна голосова кімната',
    'Queue': 'Черга',
    'Rejoin': 'Під’єднатися знову',
    'Remove': 'Видалити',
    'Remove room password': 'Прибрати пароль кімнати',
    'Remove {name}': 'Вилучити {name}',
    'Remove {name} from the queue': 'Прибрати «{name}» з черги',
    'Removing {name}…': 'Вилучаємо {name}…',
    'Room': 'Кімната',
    'Room code': 'Код кімнати',
    'Room code copied.': 'Код скопійовано.',
    'Room created: {code}': 'Кімнату створено: {code}',
    'Room name': 'Назва кімнати',
    'Room not found. Check the code and try again.': 'Кімнату не знайдено. Перевірте код і спробуйте ще раз.',
    'Room password': 'Пароль кімнати',
    'Room settings': 'Налаштування кімнати',
    'Room settings and participants': 'Налаштування кімнати та учасники',
    'Room settings saved.': 'Налаштування кімнати збережено.',
    'Room {code}': 'Кімната {code}',
    'Save changes': 'Зберегти зміни',
    'Saving room settings…': 'Зберігаємо налаштування…',
    'Seek': 'Перемотування',
    'Send them the link or the code. That is all they need.': 'Надішліть їм посилання або код. Більше нічого не потрібно.',
    'Server': 'Сервер',
    'Set or change password': 'Встановити або змінити пароль',
    'Settings': 'Налаштування',
    'Share invite link': 'Надіслати запрошення',
    'Socialka call': 'Дзвінок Socialka',
    'Someone': 'Хтось',
    'Something went wrong. Please try again.': 'Щось пішло не так. Спробуйте ще раз.',
    'Sound': 'Звук',
    'Sound quality': 'Якість звуку',
    'Speaker': 'Динамік',
    'Speaker selection is not supported in this browser. Use the system sound settings.': 'Цей браузер не підтримує вибір динаміка. Скористайтеся системними налаштуваннями звуку.',
    'Stop being DJ': 'Більше не бути діджеєм',
    'Storage request failed.': 'Помилка сховища.',
    'System default': 'Системний',
    'Take over as DJ (host)': 'Перебрати діджея (господар)',
    'Talk, simply.': 'Спілкуйтеся просто.',
    'Tap Play to start the music.': 'Натисніть «Грати», щоб почати музику.',
    'The audio engine is not ready yet. Try again in a moment.': 'Звуковий модуль ще не готовий. Спробуйте за мить.',
    'The host removed you from this room.': 'Господар вилучив вас з кімнати.',
    'The limit cannot be lower than the current {count} participants.': 'Ліміт не може бути меншим за поточну кількість учасників: {count}.',
    'The queue is empty. Add tracks from the library below.': 'Черга порожня. Додайте треки з бібліотеки нижче.',
    'This browser cannot store music files.': 'Цей браузер не може зберігати музичні файли.',
    'This file': 'Цей файл',
    'This is the last track in the queue.': 'Це останній трек у черзі.',
    'This room requires a password.': 'Для цієї кімнати потрібен пароль.',
    'Unmute': 'Увімкнути мікрофон',
    'Use headphones so the music does not leak into your microphone.': 'Користуйтеся навушниками, щоб музика не потрапляла у ваш мікрофон.',
    'Use headphones: echo cancellation is off.': 'Користуйтеся навушниками: придушення ехо вимкнено.',
    'Voice': 'Голос',
    'Voice: clear speech, works on any connection. High quality: richer sound for music, needs a good connection and headphones.': 'Голос: чітка мова, працює за будь-якого з’єднання. Висока якість: насиченіший звук для музики, потрібні хороший інтернет і навушники.',
    'Volume': 'Гучність',
    'Volume for {name}': 'Гучність: {name}',
    'You': 'Ви',
    'You are the DJ': 'Ви діджей',
    'You are the DJ. Everyone hears your music on a separate track from your voice.': 'Ви діджей. Усі чують вашу музику окремою доріжкою, не разом із голосом.',
    'Your browser cannot keep the screen on. Keep Socialka open.': 'Браузер не може тримати екран увімкненим. Не згортайте Socialka.',
    'Your name': 'Ваше ім’я',
    'Your name (optional)': 'Ваше ім’я (необов’язково)',
    'could not be saved': 'не вдалося зберегти',
    'e.g. 7KQ3HZ': 'наприклад, 7KQ3HZ',
    'next: {title}': 'далі: {title}',
    'not an audio file': 'це не аудіофайл',
    'not enough storage space': 'недостатньо місця',
    'optional': 'необов’язково',
    'this device cannot play this format': 'цей пристрій не відтворює такий формат',
    'track': 'трек',
    'track {a} of {b}': 'трек {a} з {b}',
    '{files} · {size} stored on this device': '{files} · {size} на цьому пристрої',
    '{name} could not be played on this device.': '«{name}» не вдалося відтворити на цьому пристрої.',
    '{name} is missing from the library.': '«{name}» немає в бібліотеці.',
    '{name} is the DJ.': 'Діджей — {name}.',
    // statuses
    'Connecting': 'З’єднуємо…',
    'Connected': 'З’єднано',
    'Reconnecting': 'Відновлюємо зв’язок…',
    'Failed': 'Помилка',
    'Disconnected': 'Відключено',
    'Audio lost': 'Звук втрачено',
    'Waiting for connection': 'Очікуємо з’єднання',
    'Waiting for friends': 'Чекаємо на друзів',
    // low latency / balanced / stable
    'Low latency': 'Швидко',
    'Balanced': 'Збалансовано',
    'Stable': 'Стабільно',
    // server messages
    'Room not found.': 'Кімнату не знайдено.',
    'This room is locked. Nobody new can join right now.': 'Кімната закрита. Нові учасники зараз не можуть зайти.',
    'This room is full (maximum {max} people).': 'Кімната заповнена (максимум {max}).',
    'Too many incorrect passwords. Wait 30 seconds before trying again.': 'Забагато невірних паролів. Зачекайте 30 секунд і спробуйте знову.',
    'Wrong password.': 'Невірний пароль.',
    'Only the room host can change settings.': 'Налаштування може змінювати лише господар кімнати.',
    'Only the room host can remove participants.': 'Вилучати учасників може лише господар кімнати.',
    '{name} is already the DJ.': '{name} уже діджей.',
    'The host changed the room name.': 'Господар змінив назву кімнати.',
    'The host changed the participant limit to {value}.': 'Господар змінив ліміт учасників на {value}.',
    'The host locked the room.': 'Господар закрив кімнату.',
    'The host unlocked the room.': 'Господар відкрив кімнату.',
    'The host set the default sound quality to Voice.': 'Господар встановив якість звуку за замовчуванням: «Голос».',
    'The host set the default sound quality to High quality.': 'Господар встановив якість звуку за замовчуванням: «Висока якість».',
    'The host changed the room password.': 'Господар змінив пароль кімнати.',
    'The host removed the room password.': 'Господар прибрав пароль кімнати.',
    'Queue is empty': 'Черга порожня',
    'Queue: {tracks}': 'Черга: {tracks}',
    'Everyone can control the music. Everyone adds tracks from their own device.': 'Музикою керують усі. Кожен додає треки зі свого пристрою.',
    'You control the music. Everyone adds tracks from their own device.': 'Музикою керуєте ви. Кожен додає треки зі свого пристрою.',
    'The host controls the music. You can add tracks from your own device.': 'Музикою керує господар. Ви можете додавати треки зі свого пристрою.',
    'Who controls the music': 'Хто керує музикою',
    'Only the host': 'Лише господар',
    'Everyone': 'Усі',
    'from {name}': 'від {name}',
    'Not available right now': 'Зараз недоступний',
    'Tap to start the music': 'Торкніться, щоб почати музику',
    'Your device needs a tap to start the music.': 'Щоб почати музику, пристрою потрібен дотик.',
    'My files': 'Мої файли',
    'Play now': 'Грати зараз',
    'Move {name} up': 'Підняти «{name}» вище',
    'Move {name} down': 'Опустити «{name}» нижче',
    'Only the host can control the music in this room.': 'У цій кімнаті музикою керує лише господар.',
    'The queue is full (maximum {max} tracks).': 'Черга заповнена (максимум {max} треків).',
    'This track is not available right now because its owner is away.': 'Цей трек зараз недоступний: його власника немає в кімнаті.',
    '{title} could not be played and was skipped.': '«{title}» не вдалося відтворити, трек пропущено.',
    'The queue is empty. Add your own tracks from "My files" below.': 'Черга порожня. Додайте свої треки з розділу «Мої файли» нижче.',
    'Each track plays from the device of the person who added it, so they need to stay in the room.': 'Кожен трек грає з пристрою того, хто його додав, тож цей учасник має лишатися в кімнаті.'
  },
  ru: {
    '+ Queue': '+ В очередь',
    '2 participants': '2 участника',
    '3 participants': '3 участника',
    '4 participants': '4 участника',
    'Access': 'Доступ',
    'Add a track to the queue first.': 'Сначала добавьте трек в очередь.',
    'Add music files': 'Добавить музыку',
    'Add {name} to the queue': 'Добавить «{name}» в очередь',
    'Files added: {added} of {n}.': 'Добавлено файлов: {added} из {n}.',
    'Adding {i} of {n}: {name}': 'Добавляем {i} из {n}: {name}',
    'Advanced': 'Дополнительно',
    'Allow background work': 'Разрешить работу в фоне',
    'Allow background work to help keep calls active.': 'Разрешите работу в фоне, чтобы звонок не прерывался.',
    'Audio': 'Звук',
    'Audio device selection is not available in this browser.': 'В этом браузере выбор аудиоустройств недоступен.',
    'Become DJ': 'Стать диджеем',
    'Calls and music are sent directly between participants.': 'Звонки и музыка идут напрямую между участниками.',
    'Clear': 'Очистить',
    'Close room settings': 'Закрыть настройки комнаты',
    'Close settings': 'Закрыть настройки',
    'Code': 'Код',
    'Connection log': 'Журнал соединения',
    'Copy code': 'Копировать код',
    'Copy invite link': 'Копировать приглашение',
    'Copy log': 'Копировать журнал',
    'Could not access the microphone. Check your device and try again.': 'Не удалось получить доступ к микрофону. Проверьте устройство и попробуйте ещё раз.',
    'Could not change speaker. The current output is still in use.': 'Не удалось сменить динамик. Продолжает использоваться текущий.',
    'Could not copy the log.': 'Не удалось скопировать журнал.',
    'Could not copy. Please copy it manually.': 'Не удалось скопировать. Скопируйте вручную.',
    'Could not delete the file.': 'Не удалось удалить файл.',
    'Could not list audio devices. Check browser permissions and try again.': 'Не удалось получить список аудиоустройств. Проверьте разрешения браузера и попробуйте ещё раз.',
    'Could not open the music library.': 'Не удалось открыть музыкальную библиотеку.',
    'Could not read the file.': 'Не удалось прочитать файл.',
    'Could not restore the saved speaker. Using the system output.': 'Не удалось вернуть сохранённый динамик. Используется системный.',
    'Could not save the file.': 'Не удалось сохранить файл.',
    'Could not start playback.': 'Не удалось запустить воспроизведение.',
    'Could not start the music engine.': 'Не удалось запустить музыкальный модуль.',
    'Could not switch audio mode. Keeping the current microphone.': 'Не удалось сменить режим звука. Остаётся текущий микрофон.',
    'Could not switch microphone. The current microphone is still in use.': 'Не удалось сменить микрофон. Продолжает использоваться текущий.',
    'Create a private room or join by code.': 'Создайте приватную комнату или присоединитесь по коду.',
    'Create room': 'Создать комнату',
    'DJ: {name}': 'Диджей: {name}',
    'Delete': 'Удалить',
    'Delete {name} from the library': 'Удалить «{name}» из библиотеки',
    'Friends join with the code or the invite link. Sound goes directly between you.': 'Друзья заходят по коду или ссылке-приглашению. Звук идёт напрямую между вами.',
    'Guest': 'Гость',
    'High quality': 'Высокое качество',
    'Host': 'Хозяин',
    'If words get cut off or the sound crackles, choose Stable.': 'Если слова обрезаются или звук трещит, выберите «Стабильно».',
    'In the call': 'В звонке',
    'Invite friends': 'Пригласите друзей',
    'Invite link copied.': 'Приглашение скопировано.',
    'Join my Socialka room': 'Заходи в мою комнату в Socialka',
    'Join room': 'Присоединиться',
    'KB': 'КБ',
    'Keep the screen on for the best audio. Your phone may stop the microphone when the screen is off.': 'Не выключайте экран, чтобы звук был лучше. Когда экран погас, телефон может отключить микрофон.',
    'Language': 'Язык',
    'Leave blank to keep current password': 'Оставьте пустым, чтобы не менять пароль',
    'Leave call': 'Выйти',
    'Level for everyone': 'Громкость для всех',
    'Library': 'Библиотека',
    'Lock room (prevent new participants)': 'Закрыть комнату (новые участники не смогут зайти)',
    'Locked to new participants': 'Закрыта для новых участников',
    'Log copied.': 'Журнал скопирован.',
    'MB': 'МБ',
    'Microphone': 'Микрофон',
    'Microphone access was denied. Allow microphone access and try again.': 'Доступ к микрофону запрещён. Разрешите доступ и попробуйте ещё раз.',
    'Microphone muted': 'Микрофон выключен',
    'Microphone names appear after microphone permission is granted.': 'Названия микрофонов появятся после того, как вы разрешите доступ к микрофону.',
    'Microphone recovery failed. Check microphone permission and device settings.': 'Не удалось восстановить микрофон. Проверьте разрешение и настройки устройства.',
    'Missing file': 'Файл не найден',
    'More options': 'Дополнительные параметры',
    'Music': 'Музыка',
    'Music level sent to everyone': 'Громкость музыки для всех',
    'Music volume': 'Громкость музыки',
    'Music volume (only for you)': 'Громкость музыки (только для вас)',
    'Mute': 'Выключить микрофон',
    'Next': 'Далее',
    'No DJ': 'Нет диджея',
    'No files yet. Files stay on this device.': 'Файлов пока нет. Они хранятся только на этом устройстве.',
    'No microphone devices are available.': 'Нет доступных микрофонов.',
    'No password': 'Без пароля',
    'No speaker devices are available; using the system default.': 'Нет доступных динамиков; используется системный.',
    'Nobody is the DJ. Become the DJ to play music for everyone.': 'Диджея нет. Станьте диджеем, чтобы включить музыку для всех.',
    'Not enough storage space.': 'Недостаточно места для хранения.',
    'Not now': 'Не сейчас',
    'Open to new participants': 'Открыта для новых участников',
    'Participant limit': 'Лимит участников',
    'Participants': 'Участники',
    'Password': 'Пароль',
    'Password protected': 'Защищена паролем',
    'Pause': 'Пауза',
    'Paused': 'Пауза',
    'Paused: {title}': 'Пауза: {title}',
    'Play': 'Играть',
    'Play {name} now': 'Включить «{name}» сейчас',
    'Playback buffer': 'Буфер воспроизведения',
    'Playing': 'Играет',
    'Playing: {title}': 'Играет: {title}',
    'Prev': 'Назад',
    'Private voice room': 'Приватная голосовая комната',
    'Queue': 'Очередь',
    'Rejoin': 'Подключиться снова',
    'Remove': 'Удалить',
    'Remove room password': 'Убрать пароль комнаты',
    'Remove {name}': 'Исключить {name}',
    'Remove {name} from the queue': 'Убрать «{name}» из очереди',
    'Removing {name}…': 'Исключаем {name}…',
    'Room': 'Комната',
    'Room code': 'Код комнаты',
    'Room code copied.': 'Код скопирован.',
    'Room created: {code}': 'Комната создана: {code}',
    'Room name': 'Название комнаты',
    'Room not found. Check the code and try again.': 'Комната не найдена. Проверьте код и попробуйте ещё раз.',
    'Room password': 'Пароль комнаты',
    'Room settings': 'Настройки комнаты',
    'Room settings and participants': 'Настройки комнаты и участники',
    'Room settings saved.': 'Настройки комнаты сохранены.',
    'Room {code}': 'Комната {code}',
    'Save changes': 'Сохранить изменения',
    'Saving room settings…': 'Сохраняем настройки…',
    'Seek': 'Перемотка',
    'Send them the link or the code. That is all they need.': 'Отправьте им ссылку или код. Больше ничего не нужно.',
    'Server': 'Сервер',
    'Set or change password': 'Установить или изменить пароль',
    'Settings': 'Настройки',
    'Share invite link': 'Отправить приглашение',
    'Socialka call': 'Звонок Socialka',
    'Someone': 'Кто-то',
    'Something went wrong. Please try again.': 'Что-то пошло не так. Попробуйте ещё раз.',
    'Sound': 'Звук',
    'Sound quality': 'Качество звука',
    'Speaker': 'Динамик',
    'Speaker selection is not supported in this browser. Use the system sound settings.': 'Этот браузер не поддерживает выбор динамика. Воспользуйтесь системными настройками звука.',
    'Stop being DJ': 'Больше не быть диджеем',
    'Storage request failed.': 'Ошибка хранилища.',
    'System default': 'Системный',
    'Take over as DJ (host)': 'Забрать роль диджея (хозяин)',
    'Talk, simply.': 'Общайтесь просто.',
    'Tap Play to start the music.': 'Нажмите «Играть», чтобы начать музыку.',
    'The audio engine is not ready yet. Try again in a moment.': 'Звуковой модуль ещё не готов. Попробуйте через мгновение.',
    'The host removed you from this room.': 'Хозяин исключил вас из комнаты.',
    'The limit cannot be lower than the current {count} participants.': 'Лимит не может быть меньше текущего числа участников: {count}.',
    'The queue is empty. Add tracks from the library below.': 'Очередь пуста. Добавьте треки из библиотеки ниже.',
    'This browser cannot store music files.': 'Этот браузер не может хранить музыкальные файлы.',
    'This file': 'Этот файл',
    'This is the last track in the queue.': 'Это последний трек в очереди.',
    'This room requires a password.': 'Для этой комнаты нужен пароль.',
    'Unmute': 'Включить микрофон',
    'Use headphones so the music does not leak into your microphone.': 'Используйте наушники, чтобы музыка не попадала в ваш микрофон.',
    'Use headphones: echo cancellation is off.': 'Используйте наушники: подавление эха выключено.',
    'Voice': 'Голос',
    'Voice: clear speech, works on any connection. High quality: richer sound for music, needs a good connection and headphones.': 'Голос: чёткая речь, работает при любом соединении. Высокое качество: более насыщенный звук для музыки, нужны хороший интернет и наушники.',
    'Volume': 'Громкость',
    'Volume for {name}': 'Громкость: {name}',
    'You': 'Вы',
    'You are the DJ': 'Вы диджей',
    'You are the DJ. Everyone hears your music on a separate track from your voice.': 'Вы диджей. Все слышат вашу музыку отдельной дорожкой, не вместе с голосом.',
    'Your browser cannot keep the screen on. Keep Socialka open.': 'Браузер не может держать экран включённым. Не сворачивайте Socialka.',
    'Your name': 'Ваше имя',
    'Your name (optional)': 'Ваше имя (необязательно)',
    'could not be saved': 'не удалось сохранить',
    'e.g. 7KQ3HZ': 'например, 7KQ3HZ',
    'next: {title}': 'далее: {title}',
    'not an audio file': 'это не аудиофайл',
    'not enough storage space': 'недостаточно места',
    'optional': 'необязательно',
    'this device cannot play this format': 'это устройство не воспроизводит такой формат',
    'track': 'трек',
    'track {a} of {b}': 'трек {a} из {b}',
    '{files} · {size} stored on this device': '{files} · {size} на этом устройстве',
    '{name} could not be played on this device.': '«{name}» не удалось воспроизвести на этом устройстве.',
    '{name} is missing from the library.': '«{name}» нет в библиотеке.',
    '{name} is the DJ.': 'Диджей — {name}.',
    // statuses
    'Connecting': 'Соединяем…',
    'Connected': 'Соединено',
    'Reconnecting': 'Восстанавливаем связь…',
    'Failed': 'Ошибка',
    'Disconnected': 'Отключено',
    'Audio lost': 'Звук потерян',
    'Waiting for connection': 'Ожидаем соединение',
    'Waiting for friends': 'Ждём друзей',
    'Low latency': 'Быстро',
    'Balanced': 'Сбалансированно',
    'Stable': 'Стабильно',
    // server messages
    'Room not found.': 'Комната не найдена.',
    'This room is locked. Nobody new can join right now.': 'Комната закрыта. Новые участники сейчас не могут зайти.',
    'This room is full (maximum {max} people).': 'Комната заполнена (максимум {max}).',
    'Too many incorrect passwords. Wait 30 seconds before trying again.': 'Слишком много неверных паролей. Подождите 30 секунд и попробуйте снова.',
    'Wrong password.': 'Неверный пароль.',
    'Only the room host can change settings.': 'Менять настройки может только хозяин комнаты.',
    'Only the room host can remove participants.': 'Исключать участников может только хозяин комнаты.',
    '{name} is already the DJ.': '{name} уже диджей.',
    'The host changed the room name.': 'Хозяин изменил название комнаты.',
    'The host changed the participant limit to {value}.': 'Хозяин изменил лимит участников на {value}.',
    'The host locked the room.': 'Хозяин закрыл комнату.',
    'The host unlocked the room.': 'Хозяин открыл комнату.',
    'The host set the default sound quality to Voice.': 'Хозяин установил качество звука по умолчанию: «Голос».',
    'The host set the default sound quality to High quality.': 'Хозяин установил качество звука по умолчанию: «Высокое качество».',
    'The host changed the room password.': 'Хозяин изменил пароль комнаты.',
    'The host removed the room password.': 'Хозяин убрал пароль комнаты.',
    'Queue is empty': 'Очередь пуста',
    'Queue: {tracks}': 'Очередь: {tracks}',
    'Everyone can control the music. Everyone adds tracks from their own device.': 'Музыкой управляют все. Каждый добавляет треки со своего устройства.',
    'You control the music. Everyone adds tracks from their own device.': 'Музыкой управляете вы. Каждый добавляет треки со своего устройства.',
    'The host controls the music. You can add tracks from your own device.': 'Музыкой управляет хозяин. Вы можете добавлять треки со своего устройства.',
    'Who controls the music': 'Кто управляет музыкой',
    'Only the host': 'Только хозяин',
    'Everyone': 'Все',
    'from {name}': 'от {name}',
    'Not available right now': 'Сейчас недоступен',
    'Tap to start the music': 'Нажмите, чтобы начать музыку',
    'Your device needs a tap to start the music.': 'Чтобы начать музыку, устройству нужно нажатие.',
    'My files': 'Мои файлы',
    'Play now': 'Играть сейчас',
    'Move {name} up': 'Поднять «{name}» выше',
    'Move {name} down': 'Опустить «{name}» ниже',
    'Only the host can control the music in this room.': 'В этой комнате музыкой управляет только хозяин.',
    'The queue is full (maximum {max} tracks).': 'Очередь заполнена (максимум {max} треков).',
    'This track is not available right now because its owner is away.': 'Этот трек сейчас недоступен: его владельца нет в комнате.',
    '{title} could not be played and was skipped.': '«{title}» не удалось воспроизвести, трек пропущен.',
    'The queue is empty. Add your own tracks from "My files" below.': 'Очередь пуста. Добавьте свои треки из раздела «Мои файлы» ниже.',
    'Each track plays from the device of the person who added it, so they need to stay in the room.': 'Каждый трек играет с устройства того, кто его добавил, поэтому этот участник должен оставаться в комнате.'
  }
};

let i18nLanguage = 'en';
const i18nListeners = [];

function detectLanguage() {
  try {
    const saved = localStorage.getItem(I18N_STORAGE_KEY);
    if (I18N_LANGUAGES.includes(saved)) return saved;
  } catch { /* Storage is optional. */ }
  for (const candidate of navigator.languages || [navigator.language || 'en']) {
    const code = String(candidate).toLowerCase().slice(0, 2);
    if (I18N_LANGUAGES.includes(code)) return code;
  }
  return 'en';
}

function getLanguage() { return i18nLanguage; }

function t(key, params) {
  const translated = I18N_DICTIONARY[i18nLanguage]?.[key];
  const text = translated === undefined ? key : translated;
  return params ? text.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name]))) : text;
}

function pluralIndex(language, n) {
  if (language === 'en') return n === 1 ? 0 : 1;
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 0;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 1;
  return 2;
}

// tn('participants', 3) -> "3 учасники" / "3 participants"
function tn(name, n) {
  const forms = I18N_PLURALS[name]?.[i18nLanguage] || I18N_PLURALS[name]?.en;
  if (!forms) return String(n);
  return forms[Math.min(pluralIndex(i18nLanguage, n), forms.length - 1)].replace('{n}', String(n));
}

function onLanguageChange(listener) { i18nListeners.push(listener); }

function applyTranslations(root = document) {
  for (const element of root.querySelectorAll('[data-i18n]')) {
    if (!element.dataset.i18nKey) element.dataset.i18nKey = element.textContent.trim();
    element.textContent = t(element.dataset.i18nKey);
  }
  for (const element of root.querySelectorAll('[data-i18n-attr]')) {
    for (const attribute of element.dataset.i18nAttr.split(',')) {
      const storeKey = `data-i18n-key-${attribute}`;
      if (!element.hasAttribute(storeKey)) element.setAttribute(storeKey, element.getAttribute(attribute) || '');
      element.setAttribute(attribute, t(element.getAttribute(storeKey)));
    }
  }
}

function syncLanguageControls() {
  document.documentElement.lang = i18nLanguage;
  const select = document.querySelector('#language-select');
  if (select) select.value = i18nLanguage;
  for (const button of document.querySelectorAll('[data-language]')) {
    const selected = button.dataset.language === i18nLanguage;
    button.setAttribute('aria-checked', String(selected));
    button.classList.toggle('selected', selected);
  }
}

function setLanguage(language) {
  if (!I18N_LANGUAGES.includes(language)) return;
  i18nLanguage = language;
  try { localStorage.setItem(I18N_STORAGE_KEY, language); } catch { /* Storage is optional. */ }
  applyTranslations();
  syncLanguageControls();
  for (const listener of i18nListeners) listener(language);
}

i18nLanguage = detectLanguage();
applyTranslations();
syncLanguageControls();
document.querySelector('#language-select')?.addEventListener('change', (event) => setLanguage(event.target.value));
for (const button of document.querySelectorAll('[data-language]')) {
  button.addEventListener('click', () => setLanguage(button.dataset.language));
}
