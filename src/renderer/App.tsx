import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowUpRight, AudioLines, Check, ChevronDown, CircleHelp,
  Clock3, ExternalLink, Eye, EyeOff, Globe2, KeyRound, ListFilter,
  MessageCircle, Mic, MicOff, Minus, Pin, PinOff,
  Send, Settings2, ShieldCheck, SlidersHorizontal, Sparkles, Square, Trash2, Volume2,
  WandSparkles, X
} from 'lucide-react';
import type { AppSnapshot, EntryKind, FaceEmotion, LogEntry, Phase, SecretStatus, Settings } from '../shared/types';
import { useMicrophone } from './useMicrophone';
import { EvaFace } from './EvaFace';
import { FACE_LABELS } from './face-model';
import { alternativeMicrophone, incompatibleBluetoothAudioRoute } from './audioRouting';
import { changedSettings } from './settingsDiff';

type Page = 'dialog' | 'log' | 'settings';
type SettingsTab = 'general' | 'voice' | 'persona' | 'internet' | 'secrets' | 'commands';

const sampleSettings: Settings = {
  wakeWord: 'Ева', followupSeconds: 60, sttLimit: 200, webEnabled: true,
  webDailyLimit: 20, city: 'Москва', timezone: 'Europe/Moscow',
  model: 'gpt-5-mini', sttModel: 'gpt-4o-mini-transcribe', reasoningEffort: 'low',
  ttsProvider: 'yandex', yandexVoice: 'marina', openaiVoice: 'nova',
  voiceSpeed: 1, volume: 0.8, micDeviceId: '', speakerDeviceId: '',
  micThreshold: 0.028,
  voiceInterruptEnabled: true,
  visualizer: 'face', autoFaceEmotion: true,
  persona: 'Ты — Ева, остроумная ИИ-подруга. Отвечай в женском роде, естественно, тепло и с лёгкой иронией.',
  alwaysOnTop: true, compact: true, startOnLogin: false, saveTranscripts: true
};

const preview: AppSnapshot = {
  settings: sampleSettings, secrets: { openai: false, yandex: false },
  windowMode: sampleSettings.compact ? 'mini' : 'standard',
  phase: 'ready', listening: false, busy: false, entries: [],
  sttUsed: 0, webUsed: 0, transcript: '', faceEmotion: 'neutral'
};

const stateMap: Record<Phase, { text: string; desc: string }> = {
  paused: { text: 'ПАУЗА', desc: 'Микрофон выключен' },
  ready: { text: 'СЛУШАЮ', desc: 'Жду обращения' },
  hearing: { text: 'СЛЫШУ', desc: 'Записываю фразу' },
  transcribing: { text: 'РАСПОЗНАЮ', desc: 'Преобразую речь в текст' },
  thinking: { text: 'ДУМАЮ', desc: 'Готовлю ответ' },
  searching: { text: 'ИЩУ', desc: 'Ищу информацию в интернете' },
  speaking: { text: 'ГОВОРЮ', desc: 'Озвучиваю ответ' },
  error: { text: 'ОШИБКА', desc: 'Проверь соединение или настройки' }
};

const iconByKind: Partial<Record<EntryKind, typeof Mic>> = {
  USER: MessageCircle, BOT: AudioLines, HEARING: Mic, STT: AudioLines,
  THINK: Sparkles, WEB: Globe2, SOURCE: ExternalLink, READY: Check,
  ERROR: CircleHelp, SKIP: Minus, INTERRUPT: Square, OK: Check, WORK: Activity
};

const kindTitle: Record<EntryKind, string> = {
  USER: 'ВЫ', BOT: 'ЕВА', STATUS: 'СТАТУС', HEARING: 'СЛЫШУ',
  STT: 'РАСПОЗНАЮ', THINK: 'ДУМАЮ', WEB: 'ИНТЕРНЕТ', SOURCE: 'ИСТОЧНИК',
  READY: 'ГОТОВО', ERROR: 'ОШИБКА', SKIP: 'ПРОПУЩЕНО',
  INTERRUPT: 'ПРЕРВАНО', OK: 'ЗАВЕРШЕНО', WORK: 'ПРОЦЕСС'
};

function timeStamp(time: number) {
  return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(time));
}

function Waveform({ level, phase, compact = false, mini = false }: {
  level: number; phase: Phase; compact?: boolean; mini?: boolean;
}) {
  const bars = useMemo(() => Array.from({ length: mini ? 17 : compact ? 23 : 29 }, (_, i) => {
    const middle = (mini ? 16 : compact ? 22 : 28) / 2;
    const distance = Math.abs(i - middle) / middle;
    return 0.18 + (1 - distance) * (0.42 + (Math.sin(i * 1.91) + 1) * 0.19);
  }), [compact, mini]);
  const active = phase !== 'paused' && phase !== 'error';
  return (
    <div className={`waveform ${active ? 'waveform--active' : ''} waveform--${phase} ${mini ? 'waveform--mini' : compact ? 'waveform--compact' : ''}`} aria-hidden="true">
      {bars.map((height, index) => (
        <span
          key={index}
          className="waveform__bar"
          style={{
            height: `${Math.round(mini ? 5 + height * 25 + level * 11 : 9 + height * 42 + level * 17)}px`,
            opacity: active ? 0.56 + height * 0.4 : 0.3,
            animationDelay: `${index * -47}ms`,
            animationDuration: `${720 + (index % 6) * 110}ms`
          }}
        />
      ))}
    </div>
  );
}

function Visualizer({ state, level, talking, mini = false, compact = false }: {
  state: AppSnapshot; level: number; talking: boolean; mini?: boolean; compact?: boolean;
}) {
  if (state.settings.visualizer === 'equalizer') {
    return <Waveform level={level} phase={state.phase} mini={mini} compact={compact}/>;
  }
  return <div className={`face-visualizer ${mini ? 'face-visualizer--mini' :
    compact ? 'face-visualizer--standard' : 'face-visualizer--header'}`}>
    <EvaFace emotion={state.faceEmotion} phase={state.phase}
      talking={talking} speechText={state.speechText}
      automatic={state.settings.autoFaceEmotion} mini={mini}/>
  </div>;
}

function CircleButton({
  title, children, onClick, active = false, danger = false, disabled = false
}: {
  title: string; children: React.ReactNode; onClick: () => void;
  active?: boolean; danger?: boolean; disabled?: boolean
}) {
  return <button type="button" aria-label={title} title={title} disabled={disabled}
    className={`circle-button ${active ? 'circle-button--active' : ''} ${danger ? 'circle-button--danger' : ''}`}
    onClick={onClick}>{children}</button>;
}

function Toggle({
  checked, onChange, label
}: { checked: boolean; onChange: (enabled: boolean) => void; label: string }) {
  return <button type="button" className={`toggle ${checked ? 'toggle--on' : ''}`}
    aria-label={label} aria-pressed={checked} onClick={() => onChange(!checked)}>
    <span />
  </button>;
}

function SettingRow({ title, description, children }: {
  title: string; description?: string; children: React.ReactNode
}) {
  return (
    <div className="setting-row">
      <div className="setting-row__description">
        <span>{title}</span>
        {description ? <small>{description}</small> : null}
      </div>
      <div className="setting-row__control">{children}</div>
    </div>
  );
}

function FormSection({ title, subtitle, icon: Icon, children, className = '' }: {
  title: string; subtitle?: string; icon: typeof Mic;
  children: React.ReactNode; className?: string
}) {
  return <section className={`setting-card ${className}`}>
    <div className="setting-card__header"><span className="setting-card__icon"><Icon size={19} /></span>
      <div><h3>{title}</h3>{subtitle ? <p>{subtitle}</p> : null}</div>
    </div>
    <div className="setting-card__content">{children}</div>
  </section>;
}

function SelectField({ value, values, onChange }: {
  value: string; values: { value: string; label: string }[]; onChange: (value: string) => void
}) {
  return <span className="select-wrap">
    <select value={value} onChange={event => onChange(event.target.value)}>
      {values.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select><ChevronDown size={14} /></span>;
}

function EventList({ entries, mode, onOpen }: {
  entries: LogEntry[]; mode: 'dialog' | 'log'; onOpen: (url: string) => void
}) {
  const bottom = useRef<HTMLDivElement>(null);
  const visible = entries.filter(item => mode === 'log' ||
    ['USER', 'BOT', 'WEB', 'SOURCE', 'THINK', 'ERROR'].includes(item.kind));
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [visible.length]);
  if (visible.length === 0) {
    return <div className="empty-conversation">
      <div className="empty-conversation__mark"><AudioLines size={32}/></div>
      <h2>Привет, я Ева!</h2>
      <p>Начни разговор голосом или напиши сообщение ниже. Здесь появятся твои вопросы, ответы и действия ассистента.</p>
      <span>Например: «Ева, расскажи что-нибудь интересное»</span>
    </div>;
  }
  return <div className="event-list">
    {visible.map(item => {
      const Icon = iconByKind[item.kind] || Activity;
      const isSource = item.kind === 'SOURCE' && item.url;
      return <article key={item.id} className={`event event--${item.kind.toLowerCase()}`}>
        <div className="event__badge"><Icon size={15}/></div>
        <div className="event__content">
          <div className="event__meta"><span>{kindTitle[item.kind]}</span><time>{timeStamp(item.timestamp)}</time></div>
          {isSource ? <button type="button" className="source-link" onClick={() => onOpen(item.url!)}>
            {item.text}<ArrowUpRight size={14}/>
          </button> : <p>{item.text}</p>}
        </div>
      </article>;
    })}
    <div ref={bottom}/>
  </div>;
}

function SettingsView({
  settings, secrets, onSave, onSecret, onDeleteSecret, onError, onCancel, busy, voiceStopStatus
}: {
  settings: Settings;
  secrets: SecretStatus;
  onSave: (patch: Partial<Settings>) => Promise<void>;
  onSecret: (type: keyof SecretStatus, value: string) => Promise<void>;
  onDeleteSecret: (type: keyof SecretStatus) => Promise<void>;
  onError: (message: string) => void;
  onCancel: () => void;
  busy: boolean;
  voiceStopStatus: AppSnapshot['voiceStopStatus'];
}) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [draft, setDraft] = useState<Settings>(settings);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [previewMood, setPreviewMood] = useState<FaceEmotion>('irony');
  const [previewTalking, setPreviewTalking] = useState(false);
  const [apiKeys, setApiKeys] = useState({ openai: '', yandex: '' });
  const [showKeys, setShowKeys] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);

  useEffect(() => {
    if (!dirty) setDraft(settings);
  }, [settings, dirty]);

  useEffect(() => {
    void navigator.mediaDevices?.enumerateDevices?.()
      .then(setDevices).catch(() => undefined);
  }, [tab]);

  function edit<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft(previous => ({ ...previous, [key]: value }));
    setDirty(true);
  }
  const save = async () => {
    setSaving(true);
    try {
      const patch = changedSettings(settings, draft);
      if (Object.keys(patch).length) await onSave(patch);
      setDirty(false);
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : 'Не удалось сохранить настройки');
    } finally { setSaving(false); }
  };
  const collapseNow = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const patch = changedSettings(settings, draft);
      if (Object.keys(patch).length) await onSave(patch);
      await window.eva.setCompact(true);
      setDirty(false);
      onCancel();
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : 'Не удалось свернуть виджет');
    } finally { setSaving(false); }
  };
  const saveSecret = async (kind: keyof SecretStatus) => {
    if (!apiKeys[kind].trim()) return;
    setSaving(true);
    try {
      await onSecret(kind, apiKeys[kind].trim());
      setApiKeys(previous => ({ ...previous, [kind]: '' }));
    } finally { setSaving(false); }
  };
  const devicesByKind = (kind: MediaDeviceKind) => devices.filter(device => device.kind === kind);
  const bluetoothConflict = incompatibleBluetoothAudioRoute(
    devices, draft.micDeviceId, draft.speakerDeviceId,
  );
  const otherMicrophone = alternativeMicrophone(devices);

  const items: { tab: SettingsTab; title: string; icon: typeof Mic }[] = [
    { tab: 'general', title: 'Общие', icon: Settings2 },
    { tab: 'voice', title: 'Голос и звук', icon: Mic },
    { tab: 'internet', title: 'Интернет', icon: Globe2 },
    { tab: 'persona', title: 'Характер', icon: Sparkles },
    { tab: 'secrets', title: 'ИИ и ключи', icon: KeyRound },
    { tab: 'commands', title: 'Команды', icon: SlidersHorizontal }
  ];
  return <div className="settings-shell">
    <div className="settings-nav">
      <div className="settings-nav__heading">НАСТРОЙКИ</div>
      {items.map(({ tab: itemTab, title, icon: Icon }) => <button
        type="button" key={itemTab} onClick={() => setTab(itemTab)}
        className={`settings-nav__item ${tab === itemTab ? 'active' : ''}`}>
        <Icon size={17}/>{title}
      </button>)}
      <div className="settings-nav__foot"><ShieldCheck size={17}/> Ключи защищены Windows</div>
    </div>
    <div className="settings-view">
      <div className="settings-view__header">
        <div><p className="overline">ПЕРСОНАЛИЗАЦИЯ</p><h2>{
          items.find(item => item.tab === tab)?.title
        }</h2><p>Настрой Еву под себя — изменения применяются после сохранения.</p></div>
        {dirty ? <span className="unsaved-mark">Есть изменения</span> : null}
      </div>
      <div className="settings-cards" key={tab}>
        {tab === 'general' && <>
          <FormSection title="Поведение окна" subtitle="Как Ева появляется на рабочем столе" icon={Settings2}>
            <SettingRow title="Поверх всех окон" description="Виджет всегда остаётся видимым">
              <Toggle checked={draft.alwaysOnTop} onChange={v => edit('alwaysOnTop', v)} label="Поверх всех окон"/>
            </SettingRow>
            <SettingRow title="Компактный виджет" description="Вкл.: мини 320×128 • Выкл.: обычный 390×300">
              <Toggle checked={draft.compact} onChange={v => edit('compact', v)} label="Компактный режим"/>
            </SettingRow>
            <p className="setting-note">После сохранения Ева сразу переключится между двумя размерами виджета. Настройки и диалог открываются отдельно в большом окне.</p>
            <button className="mini-action" type="button" disabled={saving}
              onClick={() => void collapseNow()}>Свернуть в виджет сейчас</button>
            <SettingRow title="Запуск вместе с Windows">
              <Toggle checked={draft.startOnLogin} onChange={v => edit('startOnLogin', v)} label="Автозапуск"/>
            </SettingRow>
          </FormSection>
          <FormSection title="Визуализация Евы" subtitle="Эквалайзер или живое лицо" icon={AudioLines}>
            <SettingRow title="Что отображать" description="В мини-виджете, обычном окне и шапке диалога">
              <SelectField value={draft.visualizer}
                onChange={value => edit('visualizer', value as Settings['visualizer'])}
                values={[
                  { value: 'equalizer', label: 'Эквалайзер' },
                  { value: 'face', label: 'Лицо' },
                ]}/>
            </SettingRow>
            {draft.visualizer === 'face' ? <>
              <SettingRow title="Эмоции по смыслу разговора"
                description="GPT выбирает одну из 16 эмоций вместе с ответом">
                <Toggle checked={draft.autoFaceEmotion}
                  onChange={value => edit('autoFaceEmotion', value)}
                  label="Автоматически выбирать эмоции"/>
              </SettingRow>
              <div className="settings-face-preview">
                <EvaFace emotion={previewMood} phase="ready"
                  talking={previewTalking}
                  speechText="О, вот это действительно интересно! Ну расскажи ещё."/>
              </div>
              <SettingRow title="Проверить эмоцию">
                <SelectField value={previewMood}
                  onChange={value => setPreviewMood(value as FaceEmotion)}
                  values={Object.entries(FACE_LABELS).map(([value, label]) => ({ value, label }))}/>
              </SettingRow>
              <button type="button" className="mini-action"
                onClick={() => setPreviewTalking(value => !value)}>
                {previewTalking ? 'Остановить движение губ' : 'Проверить движение губ'}
              </button>
              <p className="setting-note">Лицо моргает, переводит взгляд, меняет веки
                и плавно двигает губами. GPT передаёт только внутреннюю метку эмоции
                вместе с ответом — без дополнительного запроса. Это декоративная
                мимика персонажа, а не настоящие чувства.</p>
            </> : null}
          </FormSection>
          <FormSection title="Конфиденциальность" subtitle="Управление локальной историей" icon={ShieldCheck}>
            <SettingRow title="Сохранять тексты диалогов" description="История сохраняется только на этом компьютере">
              <Toggle checked={draft.saveTranscripts} onChange={v => edit('saveTranscripts', v)} label="Сохранение истории"/>
            </SettingRow>
            <p className="setting-note">Микрофон записывает только распознанные локальным детектором фразы. Звук передаётся в OpenAI для распознавания; пустые и слишком короткие записи отбрасываются.</p>
          </FormSection>
        </>}
        {tab === 'voice' && <>
          <FormSection title="Устройства" subtitle="Микрофон и динамики Windows" icon={Mic}>
            <SettingRow title="Микрофон"><SelectField value={draft.micDeviceId}
              onChange={value => edit('micDeviceId', value)}
              values={[{ value: '', label: 'Системный микрофон' },
                ...devicesByKind('audioinput').filter(device => device.deviceId).map((device, index) => ({
                  value: device.deviceId, label: device.label || `Микрофон ${index + 1}`
                }))]}/></SettingRow>
            <SettingRow title="Динамики"><SelectField value={draft.speakerDeviceId}
              onChange={value => edit('speakerDeviceId', value)}
              values={[{ value: '', label: 'Системные динамики' },
                ...devicesByKind('audiooutput').filter(device => device.deviceId).map((device, index) => ({
                  value: device.deviceId, label: device.label || `Динамики ${index + 1}`
                }))]}/></SettingRow>
            {bluetoothConflict ? <div className="audio-route-warning" role="alert">
              <strong>Bluetooth-наушники могут отключать звук Евы</strong>
              <p>Микрофон гарнитуры работает через Hands-Free, а звук направлен
                в Stereo того же устройства. Windows переключает Bluetooth-профиль,
                поэтому при включённом микрофоне речь Евы может пропадать.</p>
              {otherMicrophone ? <button type="button" className="secondary-button"
                onClick={() => edit('micDeviceId', otherMicrophone.deviceId)}>
                Выбрать «{otherMicrophone.label}»
              </button> : <p>Чтобы сохранить стереозвук, подключи отдельный микрофон.</p>}
              <small>После выбора нажми «Сохранить». Команды остановки продолжат работать.</small>
            </div> : null}
            <SettingRow title="Порог микрофона" description="Выше — меньше ложных срабатываний">
              <input aria-label="Порог микрофона" type="range" min=".008" max=".115" step=".002"
                value={draft.micThreshold} onChange={e => edit('micThreshold', Number(e.target.value))}/>
              <span className="range-value">{Math.round(draft.micThreshold * 1000)}</span>
            </SettingRow>
          </FormSection>
          <FormSection title="Озвучивание" subtitle="Выбери голос и громкость Евы" icon={Volume2}>
            <SettingRow title="Сервис озвучивания"><SelectField value={draft.ttsProvider}
              onChange={value => edit('ttsProvider', value as Settings['ttsProvider'])}
              values={[{ value: 'yandex', label: 'Yandex SpeechKit' }, { value: 'openai', label: 'OpenAI TTS' }]}/>
            </SettingRow>
            <SettingRow title="Голос">
              {draft.ttsProvider === 'yandex'
                ? <SelectField value={draft.yandexVoice} onChange={value => edit('yandexVoice', value)}
                  values={[{ value: 'marina', label: 'Марина' }, { value: 'alena', label: 'Алёна' }, { value: 'jane', label: 'Джейн' }, { value: 'oksana', label: 'Оксана' }]}/>
                : <SelectField value={draft.openaiVoice} onChange={value => edit('openaiVoice', value)}
                  values={[{ value: 'nova', label: 'Nova' }, { value: 'shimmer', label: 'Shimmer' }, { value: 'alloy', label: 'Alloy' }, { value: 'coral', label: 'Coral' }]}/>}
            </SettingRow>
            <SettingRow title="Громкость" description={`${Math.round(draft.volume * 100)} %`}>
              <input type="range" min="0" max="1" step=".05" value={draft.volume}
                aria-label="Громкость" onChange={e => edit('volume', Number(e.target.value))}/>
            </SettingRow>
            <SettingRow title="Скорость речи" description={`${draft.voiceSpeed.toFixed(2)}×`}>
              <input type="range" min=".7" max="1.3" step=".05" value={draft.voiceSpeed}
                aria-label="Скорость речи" onChange={e => edit('voiceSpeed', Number(e.target.value))}/>
            </SettingRow>
          </FormSection>
        </>}
        {tab === 'internet' && <>
          <FormSection title="Поиск в интернете" subtitle="Погода, новости и актуальные сведения" icon={Globe2}>
            <SettingRow title="Разрешить веб-поиск" description="Для вопросов о событиях, погоде, праздниках">
              <Toggle checked={draft.webEnabled} onChange={v => edit('webEnabled', v)} label="Разрешить веб-поиск"/>
            </SettingRow>
            <SettingRow title="Вопросов с поиском в день" description="Дополнительные поиски могут оплачиваться">
              <input type="number" min="1" max="100" value={draft.webDailyLimit}
                onChange={e => edit('webDailyLimit', Number(e.target.value))}/>
            </SettingRow>
          </FormSection>
          <FormSection title="Местоположение и время" subtitle="Для локального прогноза и календаря" icon={Clock3}>
            <SettingRow title="Город"><input value={draft.city} placeholder="Например, Москва"
              onChange={e => edit('city', e.target.value)}/></SettingRow>
            <SettingRow title="Часовой пояс"><input value={draft.timezone} placeholder="Europe/Moscow"
              onChange={e => edit('timezone', e.target.value)}/></SettingRow>
            <p className="setting-note">Дата и время определяются на компьютере. Обычные разговоры не используют платный поиск.</p>
          </FormSection>
        </>}
        {tab === 'persona' && <>
          <FormSection title="Роль и характер" subtitle="Как Ева разговаривает с тобой" icon={WandSparkles} className="setting-card--wide">
            <div className="persona-presets">
              {[
                { name: 'Дружелюбная', text: 'Ты Ева — дружелюбная ИИ-помощница. Говори в женском роде, тепло, естественно, кратко и с уважением.' },
                { name: 'С иронией', text: 'Ты Ева — остроумная ИИ-подруга. Говори о себе в женском роде, шути, используй лёгкий сарказм, но оставайся полезной.' },
                { name: 'Эксперт', text: 'Ты Ева — внимательная ИИ-консультантка. Отвечай по делу, точно, спокойно. Говори в женском роде.' }
              ].map(preset => <button type="button" key={preset.name}
                onClick={() => edit('persona', preset.text)}>{preset.name}</button>)}
            </div>
            <label className="full-field">Дополнительные инструкции
              <textarea rows={10} maxLength={12000} value={draft.persona}
                onChange={e => edit('persona', e.target.value)}
                placeholder="Опиши характер, юмор, манеру общения, любимые выражения..."/>
            </label>
            <div className="subtle-count">{draft.persona.length} / 12 000 символов</div>
            <p className="setting-note">Характер меняет манеру общения, но не возможности приложения.
              Ева общается голосом, показывает текст разговора и может искать информацию
              в интернете, если поиск включён. Доступ к файлам и программам компьютера,
              а также приём вложений ей недоступны.</p>
          </FormSection>
        </>}
        {tab === 'secrets' && <>
          <FormSection title="Ключи доступа" subtitle="Хранятся зашифрованно средствами Windows" icon={KeyRound} className="setting-card--wide">
            {([
              { type: 'openai', label: 'OpenAI API key', hint: 'Распознавание речи, GPT и веб-поиск' },
              { type: 'yandex', label: 'Yandex SpeechKit API key', hint: 'Озвучивание через Яндекс' }
            ] as const).map(item => <div className="secret-field" key={item.type}>
              <div className="secret-field__title"><span>{item.label}</span>
                <small className={secrets[item.type] ? 'green' : ''}>
                  {secrets[item.type] ? 'Ключ сохранён' : 'Не настроено'}</small></div>
              <p>{item.hint}</p>
              <div className="secret-field__control">
                <input type={showKeys ? 'text' : 'password'} autoComplete="off"
                  value={apiKeys[item.type]}
                  placeholder={secrets[item.type] ? '••••••••••••••••  (введи новый ключ для замены)' : 'Вставь ключ'}
                  onChange={e => setApiKeys(state => ({ ...state, [item.type]: e.target.value }))}/>
                <button type="button" className="icon-button" title="Показать или скрыть"
                  onClick={() => setShowKeys(v => !v)}>{showKeys ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
                <button type="button" className="mini-action" disabled={!apiKeys[item.type].trim() || saving}
                  onClick={() => void saveSecret(item.type)}>Сохранить</button>
                {secrets[item.type] ? <button type="button" className="icon-button icon-button--danger"
                  title="Удалить сохранённый ключ" onClick={() => void onDeleteSecret(item.type)}>
                  <Trash2 size={16}/></button> : null}
              </div>
            </div>)}
            <p className="setting-note"><ShieldCheck size={15}/> Сохранённые ключи не возвращаются в интерфейс. Не вводи их в чат и не публикуй файлы данных приложения.</p>
          </FormSection>
          <FormSection title="Модели OpenAI" subtitle="Для ответов и распознавания речи" icon={Sparkles} className="setting-card--wide">
            <SettingRow title="Модель GPT"><input value={draft.model} onChange={e => edit('model', e.target.value)}/></SettingRow>
            <SettingRow title="Модель распознавания"><input value={draft.sttModel} onChange={e => edit('sttModel', e.target.value)}/></SettingRow>
            <SettingRow title="Глубина рассуждения"><SelectField value={draft.reasoningEffort}
              onChange={value => edit('reasoningEffort', value as Settings['reasoningEffort'])}
              values={[{ value: 'minimal', label: 'Минимальная' }, { value: 'low', label: 'Низкая' },
                { value: 'medium', label: 'Средняя' }]}/></SettingRow>
          </FormSection>
        </>}
        {tab === 'commands' && <>
          <FormSection title="Голосовое управление" subtitle="Как звать Еву и продолжать разговор" icon={AudioLines}>
            <SettingRow title="Имя активации" description="Слово в начале первой фразы">
              <input value={draft.wakeWord} maxLength={30} onChange={e => edit('wakeWord', e.target.value)}/>
            </SettingRow>
            <SettingRow title="Продолжение без имени" description="Секунд после окончания ответа">
              <input type="number" min="0" max="300" value={draft.followupSeconds}
                onChange={e => edit('followupSeconds', Number(e.target.value))}/>
            </SettingRow>
            <SettingRow title="Распознаваний в час" description="Ограничитель затрат OpenAI">
              <input type="number" min="1" max="500" value={draft.sttLimit}
                onChange={e => edit('sttLimit', Number(e.target.value))}/>
            </SettingRow>
          </FormSection>
          <FormSection title="Перебивание" subtitle="Управление длинными ответами" icon={Square}>
            <SettingRow title="Останавливать голосом" description="Локальный Vosk, без облачных запросов">
              <Toggle checked={draft.voiceInterruptEnabled}
                onChange={v => edit('voiceInterruptEnabled', v)}
                label="Голосовое перебивание"/>
            </SettingRow>
            <div className="command-preview">
              <kbd>Ева, стоп</kbd><kbd>Стоп</kbd><kbd>Хватит</kbd>
            </div>
            <p className="setting-note">Работает во время ответа и поиска, даже когда Ева говорит. В наушниках меньше ложных срабатываний. Кнопка ■ остаётся доступна всегда.</p>
            <p className="setting-note">Локальный распознаватель: {
              !draft.voiceInterruptEnabled ? 'выключен' :
              voiceStopStatus === 'ready' ? 'готов' :
              voiceStopStatus === 'loading' ? 'загружается' :
              voiceStopStatus === 'unavailable' ? 'недоступен (проверь модель и движок)' :
              'не запущен'
            }.</p>
          </FormSection>
        </>}
      </div>
      <footer className="settings-actions">
        <span>{busy ? 'Ассистент занят — настройки будут применены без потери истории' : 'Изменения останутся на этом компьютере'}</span>
        <div>
          <button className="secondary-button" type="button" onClick={() => { setDraft(settings); setDirty(false); onCancel(); }}>Отмена</button>
          <button className="primary-button" type="button" disabled={!dirty || saving}
            onClick={() => void save()}><Check size={16}/>{saving ? 'Сохраняю...' : 'Сохранить'}</button>
        </div>
      </footer>
    </div>
  </div>;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [page, setPage] = useState<Page>('dialog');
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [dismissedBackendError, setDismissedBackendError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [talking, setTalking] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const audioUrl = useRef<string | null>(null);
  const snapshotRef = useRef<AppSnapshot | null>(null);
  snapshotRef.current = snapshot;

  const isElectron = typeof window.eva !== 'undefined';
  const state = snapshot ?? preview;
  const visibleError = error || (state.error && state.error !== dismissedBackendError ? state.error : '');
  const { level, recording, permission } = useMicrophone(isElectron ? state : null, setError);
  const phase = recording ? 'hearing' : state.phase;
  const status = permission === 'recovering' && state.listening && !state.busy
    ? { text: 'ПОДКЛЮЧАЮ', desc: 'Восстанавливаю связь с микрофоном' }
    : stateMap[phase];
  const microphoneLabel = !state.listening ? 'Пауза'
    : state.busy && ['thinking','searching','speaking'].includes(state.phase) &&
      state.settings.voiceInterruptEnabled && state.voiceStopStatus === 'ready' ? 'Жду «Стоп»'
    : state.busy ? 'Занята'
    : permission === 'recovering' ? 'Переподключаю'
    : permission === 'denied' ? 'Нет доступа'
    : permission === 'granted' ? 'Активна'
    : 'Подключаю';

  useEffect(() => {
    if (!window.eva) {
      setSnapshot(preview);
      return;
    }
    let active = true;
    void window.eva.getSnapshot().then(data => { if (active) setSnapshot(data); })
      .catch(reason => { if (active) setError(String(reason)); });
    const unsubscribe = window.eva.onSnapshot(data => { if (active) setSnapshot(data); });
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!window.eva) return;
    const cleanupAudio = () => {
      setTalking(false);
      const current = audio.current;
      const url = audioUrl.current;
      // Detach first: removing the source can emit a late MEDIA_ERR_SRC_NOT_SUPPORTED
      // in Chromium, but that is NOT a real output-device failure.
      audio.current = null;
      audioUrl.current = null;
      if (current) {
        current.onended = null;
        current.onerror = null;
        current.pause();
        current.removeAttribute('src');
        current.load();
      }
      if (url) URL.revokeObjectURL(url);
    };
    const unsubscribe = window.eva.onPlayback(async packet => {
      cleanupAudio();
      let player: HTMLAudioElement | null = null;
      try {
        const binary = atob(packet.wavBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
        player = new Audio(url);
        audio.current = player;
        audioUrl.current = url;
        player.volume = snapshotRef.current?.settings.volume ?? 0.8;
        const sinkId = snapshotRef.current?.settings.speakerDeviceId;
        if (sinkId && 'setSinkId' in player) {
          try { await (player as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(sinkId); }
          catch { /* fall back to default output */ }
        }
        if (audio.current !== player) return; // stopped while selecting the device
        player.onended = () => {
          if (audio.current !== player) return;
          cleanupAudio();
          window.eva.playbackFinished(packet.id);
        };
        player.onerror = () => {
          if (audio.current !== player) return;
          const mediaCode = player?.error?.code;
          cleanupAudio();
          window.eva.playbackFailed(packet.id,
            `Ошибка воспроизведения звука${mediaCode ? ` (код ${mediaCode})` : ''}`);
          setError('Ошибка звукового устройства или воспроизведения.');
        };
        await player.play();
        if (audio.current === player) setTalking(true);
      } catch (reason) {
        if (player && audio.current !== player) return; // canceled: not an error
        cleanupAudio();
        const description = reason instanceof Error ? reason.name : 'Неизвестная ошибка';
        window.eva.playbackFailed(packet.id, `Не удалось запустить воспроизведение (${description})`);
        setError('Не удалось воспроизвести голос. Проверь звуковое устройство.');
      }
    });
    const unsubscribeStop = window.eva.onStopPlayback(cleanupAudio);
    return () => { unsubscribe(); unsubscribeStop(); cleanupAudio(); };
  }, []);

  const action = useCallback(async (operation: () => Promise<unknown>) => {
    if (!window.eva) return;
    setBusyAction(true);
    try { await operation(); setError(''); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusyAction(false); }
  }, []);

  const toggleMicrophone = () => void action(() => window.eva.setListening(!state.listening));
  const stop = () => void action(() => window.eva.stop());
  const expand = (nextPage: Page = 'dialog') => {
    setPage(nextPage);
    void action(() => window.eva.setCompact(false));
  };
  const submit = () => {
    const message = input.trim();
    if (!message) return;
    setInput('');
    void action(() => window.eva.sendText(message));
  };
  const updateSettings = async (patch: Partial<Settings>) => {
    setSnapshot(await window.eva.updateSettings(patch));
    setError('');
  };
  const mutateSecret = async (name: keyof SecretStatus, value: string) => {
    await window.eva.saveSecret(name, value);
    setSnapshot(await window.eva.getSnapshot());
  };
  const removeSecret = async (name: keyof SecretStatus) => {
    await window.eva.clearSecret(name);
    setSnapshot(await window.eva.getSnapshot());
  };

  return <div className={`app-shell app-shell--${state.windowMode}`}>
    {state.windowMode === 'mini' ? <>
      <header className="compact-header drag-region">
        <span className="brand-mark"><AudioLines size={15}/></span>
        <strong>Ева</strong>
        <span className={`compact-live ${state.listening && permission === 'granted' ? 'compact-live--on' : ''}`}
          title={`${status.desc}. ${microphoneLabel}`}>
          <span/>{status.text}
        </span>
        <div className="compact-header__actions no-drag">
          <button type="button" className="topbar-button" title={state.settings.alwaysOnTop ? 'Открепить окно' : 'Поверх окон'}
            onClick={() => void action(() => window.eva.setAlwaysOnTop(!state.settings.alwaysOnTop))}>
            {state.settings.alwaysOnTop ? <Pin size={14}/> : <PinOff size={14}/>}</button>
          <button type="button" className="topbar-button" title="Настройки" onClick={() => expand('settings')}><Settings2 size={15}/></button>
          <button type="button" className="topbar-button" title="Скрыть в трей" onClick={() => window.eva?.close()}><X size={15}/></button>
        </div>
      </header>
      <main className="mini-widget-main">
        <div className="mini-widget-row">
          <div className="mini-widget-wave" title={status.desc}>
            <Visualizer state={state} level={level} talking={talking} mini/>
          </div>
          <div className="mini-widget-buttons no-drag">
            <button type="button" className={`mini-widget-button ${state.listening ? 'mini-widget-button--active' : ''}`}
              title={state.listening ? 'Выключить микрофон' : 'Включить микрофон'}
              aria-label={state.listening ? 'Выключить микрофон' : 'Включить микрофон'}
              onClick={toggleMicrophone}>
              {state.listening ? <Mic size={17}/> : <MicOff size={17}/>}
            </button>
            <button type="button" className="mini-widget-button mini-widget-button--stop"
              title="Остановить ответ" aria-label="Остановить ответ"
              disabled={!state.busy && phase !== 'speaking'} onClick={stop}>
              <Square size={13} fill="currentColor"/>
            </button>
            <button type="button" className="mini-widget-button"
              title="Открыть диалог" aria-label="Открыть диалог"
              onClick={() => expand('dialog')}><MessageCircle size={17}/></button>
          </div>
        </div>
        <div className="mini-widget-caption" title={state.transcript || status.desc}>
          <span className="mini-widget-caption__text">
            {phase === 'error' && state.error ? state.error :
              state.transcript || (phase === 'ready' ? `Скажи «${state.settings.wakeWord}, привет!»` : status.desc)}
          </span>
        </div>
      </main>
    </> : state.windowMode === 'standard' ? <>
      <header className="compact-header drag-region">
        <span className="brand-mark"><AudioLines size={19}/></span>
        <strong>Ева</strong>
        <span className={`compact-live ${state.listening && permission === 'granted' ? 'compact-live--on' : ''}`}>
          <span/>{microphoneLabel}
        </span>
        <div className="compact-header__actions no-drag">
          <button type="button" className="topbar-button"
            title={state.settings.alwaysOnTop ? 'Открепить окно' : 'Поверх окон'}
            onClick={() => void action(() => window.eva.setAlwaysOnTop(!state.settings.alwaysOnTop))}>
            {state.settings.alwaysOnTop ? <Pin size={17}/> : <PinOff size={17}/>}
          </button>
          <button type="button" className="topbar-button" title="Настройки" onClick={() => expand('settings')}><Settings2 size={17}/></button>
          <button type="button" className="topbar-button" title="Свернуть" onClick={() => window.eva?.minimize()}><Minus size={17}/></button>
          <button type="button" className="topbar-button" title="Скрыть в трей" onClick={() => window.eva?.close()}><X size={17}/></button>
        </div>
      </header>
      <main className="widget-main">
        <Visualizer state={state} level={level} talking={talking} compact/>
        <span className={`state-pill state-pill--${phase}`}><span/>{status.text}</span>
        <div className="widget-transcript" title={state.transcript || status.desc}>
          <span className="widget-transcript__text">
            {phase === 'error' && state.error ? state.error
              : state.transcript || (phase === 'ready' ? `Скажи «${state.settings.wakeWord}, привет!»` : status.desc)}
          </span>
        </div>
      </main>
      <footer className="widget-controls">
        <CircleButton title={state.listening ? 'Выключить микрофон' : 'Включить микрофон'}
          onClick={toggleMicrophone} active={state.listening}>
          {state.listening ? <Mic size={21}/> : <MicOff size={21}/>}
        </CircleButton>
        <CircleButton title="Остановить ответ" onClick={stop} danger
          disabled={!state.busy && phase !== 'speaking'}><Square size={17} fill="currentColor"/></CircleButton>
        <CircleButton title="Развернуть диалог" onClick={() => expand('dialog')}><MessageCircle size={19}/></CircleButton>
      </footer>
    </> : <>
      <header className="expanded-header drag-region">
        <div className="expanded-header__identity"><span className="brand-mark"><AudioLines size={20}/></span>
          <strong>Ева</strong><span className="expanded-header__divider"/>
          <span className="expanded-header__subtitle">Голосовой ассистент</span></div>
        <div className="expanded-header__status"><Visualizer state={state} level={level} talking={talking}/><span className={`state-pill state-pill--${phase}`}><span/>{status.text}</span></div>
        <div className="expanded-header__controls no-drag">
          <button className="topbar-button" title="Поверх всех окон" onClick={() => void action(() => window.eva.setAlwaysOnTop(!state.settings.alwaysOnTop))}>
            {state.settings.alwaysOnTop ? <Pin size={17}/> : <PinOff size={17}/>}</button>
          <button className="topbar-button" title="Вернуться к виджету" onClick={() => void action(() => window.eva.setCompact(true))}><Minus size={18}/></button>
          <button className="topbar-button" title="Скрыть в трей" onClick={() => window.eva?.close()}><X size={18}/></button>
        </div>
      </header>
      <div className="expanded-body">
        <aside className="sidebar">
          <div className="sidebar__section-label">РАБОЧЕЕ ПРОСТРАНСТВО</div>
          <button className={`sidebar__link ${page === 'dialog' ? 'selected' : ''}`} onClick={() => setPage('dialog')}><MessageCircle size={18}/>Диалог</button>
          <button className={`sidebar__link ${page === 'log' ? 'selected' : ''}`} onClick={() => setPage('log')}><Activity size={18}/>Журнал событий</button>
          <button className={`sidebar__link ${page === 'settings' ? 'selected' : ''}`} onClick={() => setPage('settings')}><Settings2 size={18}/>Настройки</button>
          <div className="sidebar__spacer"/>
          <div className="sidebar__assistant-status">
            <span className={`small-dot ${state.listening ? 'small-dot--active' : ''}`}/>
            <span>{state.listening ? 'Ева слушает' : 'Микрофон отключён'}</span>
          </div>
          <div className="sidebar__usage">
            <div><span>Распознавания</span><strong>{state.sttUsed}/{state.settings.sttLimit}</strong></div>
            <div className="progress-track"><span style={{ width: `${Math.min(100, state.sttUsed / Math.max(1, state.settings.sttLimit) * 100)}%` }}/></div>
            <div><span>Веб-поиск</span><strong>{state.webUsed}/{state.settings.webDailyLimit}</strong></div>
            <div className="progress-track"><span style={{ width: `${Math.min(100, state.webUsed / Math.max(1, state.settings.webDailyLimit) * 100)}%` }}/></div>
          </div>
          <div className="sidebar__copyright">ЕВА • WINDOWS <span>v0.3.3</span></div>
        </aside>
        {page === 'settings' ? <SettingsView settings={state.settings} secrets={state.secrets}
          onSave={updateSettings} onSecret={mutateSecret} onDeleteSecret={removeSecret}
          onError={setError}
          onCancel={() => setPage('dialog')} busy={state.busy} voiceStopStatus={state.voiceStopStatus}/>
          : <main className="conversation">
            <div className="conversation__heading">
              <div><p className="overline">{page === 'dialog' ? 'ГОЛОСОВОЙ ДИАЛОГ' : 'ДИАГНОСТИКА'}</p>
                <h1>{page === 'dialog' ? 'Диалог с Евой' : 'Журнал событий'}</h1>
                <p>{page === 'dialog' ? 'Сообщения и ответы помощницы' : 'Все этапы обработки, поиска и озвучивания'}</p></div>
              <div className="conversation__actions">
                {page === 'dialog' ?
                  <button className="filter-button" onClick={() => setPage('log')}><ListFilter size={17}/> Показать лог</button> :
                  <button className="filter-button" onClick={() => setPage('dialog')}><MessageCircle size={17}/> Диалог</button>}
                <button className="filter-button" title="Очистить историю"
                  onClick={() => { if (confirm('Очистить историю диалога на этом компьютере?')) void action(() => window.eva.clearHistory()); }}>
                  <Trash2 size={17}/></button>
              </div>
            </div>
            <div className="conversation__entries"><EventList entries={state.entries} mode={page}
              onOpen={url => void action(() => window.eva.openExternal(url))}/></div>
            <div className="conversation__composer">
              <input value={input} placeholder="Напиши Еве или обратись голосом..."
                onChange={event => setInput(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') submit(); }}/>
              <button title="Отправить" className="composer-send" onClick={submit} disabled={!input.trim() || busyAction}><Send size={18}/></button>
              <span className="composer-divider"/>
              <CircleButton title={state.listening ? 'Выключить микрофон' : 'Включить микрофон'}
                active={state.listening} onClick={toggleMicrophone}>{state.listening ? <Mic size={19}/> : <MicOff size={19}/>}</CircleButton>
              <CircleButton title="Прервать ответ" danger disabled={!state.busy} onClick={stop}><Square size={16} fill="currentColor"/></CircleButton>
            </div>
          </main>}
      </div>
    </>}
    {!isElectron ? <div className="preview-banner"><Eye size={14}/> Предпросмотр интерфейса. Для работы запусти Electron через npm run dev.</div> : null}
    {permission === 'denied' && state.listening ? <div className="toast toast--error"><MicOff size={15}/> Доступ к микрофону запрещён.</div> : null}
    {visibleError ? <div className="toast toast--error"><span>{visibleError}</span>
      <button title="Закрыть" onClick={() => { setError(''); setDismissedBackendError(state.error ?? null); }}><X size={14}/></button>
    </div> : null}
  </div>;
}
