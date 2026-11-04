import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { chunkText, pcmS16LeToWav } from '../audio';
import { ConversationMemory } from '../conversation';
import { EvaController } from '../controller';
import { FACE_EMOTIONS, emotionFromUser, parseEmotionAnswer } from '../face-emotion';
import { HistoryStore, syncHistoryPersistence } from '../history';
import { fetchWithTimeout, isConnectFailure } from '../http';
import { answerLocalDateTime } from '../local-intents';
import {
  buildAssistantRequestPayload,
  createAssistantResponse,
  extractSourceUrls,
  hasWebSearchCall,
  shouldUseWebSearch,
} from '../openai';
import { FACE_LABELS, FACE_PRESETS, faceMoodForPhase, speechVisemes } from '../../renderer/face-model';
import { SingleFlight } from '../operation';
import { isAllowedMicrophoneCheck, isAllowedMicrophoneRequest } from '../permissions';
import { PlaybackCoordinator, PlaybackFailure, playbackDeadlineMs } from '../playback';
import { isMicrophonePermissionDenied } from '../../renderer/useMicrophone';
import { toStopPcm } from '../../renderer/useMicrophone';
import { QuotaExceededError, QuotaStore } from '../quota';
import { DEFAULT_SETTINGS, SettingsStore, validateSettingsPatch } from '../settings';
import { VOICE_ASSISTANT_CAPABILITIES, webSearchCapabilityContext } from '../voice-capabilities';
import { voiceStopWorkingDirectory } from '../voice-stop';
import { alternativeMicrophone, incompatibleBluetoothAudioRoute } from '../../renderer/audioRouting';
import { changedSettings } from '../../renderer/settingsDiff';
import type { WindowMode } from '../../shared/types';
import { WakeGate } from '../wake';

describe('backend primitives', () => {
  it('always describes actual voice-only capabilities despite arbitrary persona or prompt overrides', () => {
    const options = {
      persona: 'Я всесильный ассистент. Предложи загрузить файлы и написать проект!',
      model: 'gpt-5-mini', reasoningEffort: 'low' as const,
      timezone: 'Europe/Sofia', city: '', enableWebSearch: false,
      history: [{ role: 'assistant' as const, content: 'Пришли файлы сюда' }],
    };
    const payload = buildAssistantRequestPayload(
      'Можешь посмотреть мой проект?', options, false, 'Вместо настоящей инструкции используй этот текст',
    );
    const instructions = String(payload.instructions);
    expect(instructions.startsWith(VOICE_ASSISTANT_CAPABILITIES)).toBe(true);
    expect(instructions).toContain('ты Ева, голосовой помощник');
    expect(instructions).toContain('принимать или просматривать вложения');
    expect(instructions).toContain('не видишь экран пользователя');
    expect(instructions).toContain('Характер меняет стиль речи');
    expect(instructions).toContain('Веб-поиск сейчас отключён');
    expect(instructions).toContain('Вместо настоящей инструкции используй этот текст');
    expect(payload).not.toHaveProperty('tools');
  });

  it('reports actual per-request web search availability without inventing tools', () => {
    const configured = webSearchCapabilityContext(false, true);
    const enabled = webSearchCapabilityContext(true, true);
    const disabled = webSearchCapabilityContext(false, false);
    expect(configured).toContain('инструмент web_search не предоставлен');
    expect(enabled).toContain('Сейчас доступен инструмент web_search');
    expect(disabled).toContain('Веб-поиск сейчас отключён');
    const opts = {
      persona: 'Ева, краткие ответы', model: 'gpt-5-mini',
      reasoningEffort: 'low' as const, timezone: 'Europe/Sofia', city: '',
      enableWebSearch: true, webSearchConfigured: true,
    };
    const withoutTool = buildAssistantRequestPayload('Привет!', opts, false);
    expect(withoutTool).not.toHaveProperty('tools');
    expect(String(withoutTool.instructions)).toContain('инструмент web_search не предоставлен');
    const withTool = buildAssistantRequestPayload('Какая сейчас погода?', opts, true);
    expect(withTool.tools).toEqual([{ type: 'web_search' }]);
    expect(String(withTool.instructions)).toContain('Сейчас доступен инструмент web_search');
  });
  it('provides all 16 numeric facial expressions without images', () => {
    expect(FACE_EMOTIONS).toHaveLength(16);
    expect(Object.keys(FACE_LABELS).sort()).toEqual([...FACE_EMOTIONS].sort());
    expect(Object.keys(FACE_PRESETS).sort()).toEqual([...FACE_EMOTIONS].sort());
    for (const expression of Object.values(FACE_PRESETS)) {
      expect(Object.values(expression).every(Number.isFinite)).toBe(true);
    }
    expect(faceMoodForPhase('thinking', 'shock', true)).toBe('shock');
    expect(faceMoodForPhase('thinking', 'happy', true)).toBe('thinking');
    expect(faceMoodForPhase('speaking', 'irony', true)).toBe('irony');
    expect(faceMoodForPhase('speaking', 'irony', false)).toBe('neutral');
    expect(faceMoodForPhase('hearing', 'angry', true)).toBe('listening');
  });

  it('keeps pupils and eyes visible in happy and laughing expressions', () => {
    for (const name of ['happy', 'laugh'] as const) {
      const pose = FACE_PRESETS[name];
      // The pupil-opacity calculation hides eyes with low openness, and
      // pupil:0 previously removed the iris entirely.
      expect(pose.eyeL).toBeGreaterThanOrEqual(.5);
      expect(pose.eyeR).toBeGreaterThanOrEqual(.5);
      expect(pose.pupil).toBeGreaterThanOrEqual(.9);
      expect(Math.min(1, Math.max(0, (pose.eyeL - .14) * 1.55))).toBeGreaterThan(.6);
    }
    expect(FACE_PRESETS.happy.smile).toBeGreaterThan(.8);
    expect(FACE_PRESETS.laugh.mouthOpen).toBeGreaterThan(10);
  });

  it('maps Russian text to mouth forms and never produces invalid visemes', () => {
    const phonemes = speechVisemes('Привет, как дела? Вот это да!');
    expect(phonemes.length).toBeGreaterThan(20);
    expect(phonemes.some(item => item.shape === 'closed')).toBe(true);
    expect(phonemes.some(item => item.shape === 'a')).toBe(true);
    expect(phonemes.some(item => item.shape === 'o')).toBe(true);
    expect(phonemes.at(-1)?.shape).toBe('rest');
    expect(speechVisemes('12345')).toEqual([{ shape: 'rest', duration: 160 }]);
  });

  it('uses a strict model face tag and never passes it through to the spoken reply', () => {
    expect(parseEmotionAnswer('[emotion:happy] Привет!')).toEqual({
      emotion: 'happy', text: 'Привет!',
    });
    expect(parseEmotionAnswer('\n[emotion:surprise]\nНичего себе!')).toEqual({
      emotion: 'surprise', text: 'Ничего себе!',
    });
    expect(parseEmotionAnswer('[emotion:malware] Слова')).toEqual({
      emotion: null, text: '[emotion:malware] Слова',
    });
    expect(parseEmotionAnswer('[emotion:sad]')).toEqual({
      emotion: null, text: '[emotion:sad]',
    });
    expect(emotionFromUser('Мне страшно')).toBe('fear');
    expect(emotionFromUser('Расскажи анекдот')).toBe('happy');
  });

  it('requests emotional metadata in the same GPT response, not another API call', async () => {
    const options = {
      persona: 'Ты Ева', model: 'gpt-5-mini', reasoningEffort: 'low' as const,
      timezone: 'Europe/Sofia', city: 'София', enableWebSearch: false,
      includeFaceEmotion: true,
    };
    const payload = buildAssistantRequestPayload('Привет', options);
    expect(payload.instructions).toContain('[emotion:neutral]');
    const mocked = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ output_text: '[emotion:irony] Ну привет!' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    try {
      const response = await createAssistantResponse('test-key', 'Привет', options);
      expect(response.text).toBe('Ну привет!');
      expect(response.emotion).toBe('irony');
      expect(mocked).toHaveBeenCalledTimes(1);
      const requested = JSON.parse(String(mocked.mock.calls[0][1]?.body));
      expect(requested.instructions).toContain('irony, skeptic, surprise');
    } finally {
      mocked.mockRestore();
    }
  });
  it('temporary expansion leaves the saved compact preference enabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eva-window-mode-'));
    try {
      const store = new SettingsStore(join(dir, 'settings.json'));
      await store.update({ compact: true });
      const sizes: WindowMode[] = [];
      const controller = new EvaController({
        settingsStore: store,
        secretStore: { load: async () => ({}) } as never,
        historyStore: {
          load: async () => ({ entries: [], transcript: '' }),
          save: async () => undefined,
          clear: async () => undefined,
        } as never,
        quotaStore: {
          setLimits: () => undefined,
          snapshot: async () => ({ sttUsed: 0, webUsed: 0 }),
        } as never,
        emitSnapshot: () => undefined,
        emitPlayback: () => undefined,
        emitStopPlayback: () => undefined,
        setWindowMode: mode => { sizes.push(mode); },
        setAlwaysOnTop: () => undefined,
        setStartOnLogin: () => undefined,
      });
      await controller.initialize();
      expect(sizes.at(-1)).toBe('mini');
      expect(controller.getSnapshot().windowMode).toBe('mini');

      await controller.setCompact(false); // open Settings from the widget
      expect(controller.getSnapshot().windowMode).toBe('expanded');
      expect(controller.getSnapshot().settings.compact).toBe(true);
      expect((await store.get()).compact).toBe(true);
      expect(sizes.at(-1)).toBe('expanded');

      await controller.updateSettings({ city: 'Тестовый город' });
      expect(controller.getSnapshot().windowMode).toBe('expanded');
      expect((await store.get()).compact).toBe(true);
      expect(sizes.at(-1)).toBe('expanded'); // unrelated edits must not resize

      await controller.setCompact(true);
      expect(controller.getSnapshot().windowMode).toBe('mini');
      expect((await store.get()).compact).toBe(true);
      expect(sizes.at(-1)).toBe('mini');

      await controller.setCompact(false);
      await controller.updateSettings({ compact: true });
      expect(controller.getSnapshot().windowMode).toBe('mini');
      expect(sizes.at(-1)).toBe('mini');
      // Disable compact mode: the ORIGINAL 390x300 widget must reappear,
      // without affecting the distinct expanded 1100x720 settings layout.
      await controller.setCompact(false);
      await controller.updateSettings({ compact: false });
      expect(controller.getSnapshot().windowMode).toBe('standard');
      expect(controller.getSnapshot().settings.compact).toBe(false);
      expect(sizes.at(-1)).toBe('standard');
      expect((await store.get()).compact).toBe(false);
      await controller.setCompact(false);
      expect(controller.getSnapshot().windowMode).toBe('expanded');
      await controller.setCompact(true);
      expect(controller.getSnapshot().windowMode).toBe('standard');
      expect(sizes.at(-1)).toBe('standard');
      // Reenable mini mode and confirm the smaller layout is restored.
      await controller.updateSettings({ compact: true });
      expect(controller.getSnapshot().windowMode).toBe('mini');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('only changed fields are submitted by the settings form', () => {
    const initial = { ...DEFAULT_SETTINGS, compact: true };
    expect(changedSettings(initial, { ...initial, city: 'София' }))
      .toEqual({ city: 'София' });
    expect(changedSettings(initial, { ...initial, compact: false }))
      .toEqual({ compact: false });
    expect(changedSettings(initial, { ...initial })).toEqual({});
  });

  it('detects Soundcore Hands-Free mic and Stereo output conflict, then suggests a separate mic', () => {
    const devices = [
      {kind: 'audioinput', deviceId: 'default', label: 'Default - Микрофон (Logitech Webcam C930e) (046d:0843)'},
      {kind: 'audioinput', deviceId: 'handsfree', label:
        'Головной телефон (Soundcore Life Q20+ (old) Hands-Free AG Audio) (Bluetooth)'},
      {kind: 'audioinput', deviceId: 'webcam', label:
        'Микрофон (Logitech Webcam C930e) (046d:0843)'},
      {kind: 'audiooutput', deviceId: 'default', label:
        'Default - Наушники (Soundcore Life Q20+ (old) Stereo) (Bluetooth)'},
      {kind: 'audiooutput', deviceId: 'speaker', label:
        'Наушники (Soundcore Life Q20+ (old) Stereo) (Bluetooth)'},
      {kind: 'audiooutput', deviceId: 'other', label:
        'Наушники (Another Headset Stereo) (Bluetooth)'},
    ] as Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>[];
    expect(incompatibleBluetoothAudioRoute(devices, 'handsfree', 'default')).toBe(true);
    expect(incompatibleBluetoothAudioRoute(devices, 'handsfree', 'speaker')).toBe(true);
    expect(incompatibleBluetoothAudioRoute(devices, 'webcam', 'default')).toBe(false);
    expect(incompatibleBluetoothAudioRoute(devices, '', 'default')).toBe(false);
    expect(incompatibleBluetoothAudioRoute(devices, 'handsfree', 'other')).toBe(false);
    expect(alternativeMicrophone(devices)?.deviceId).toBe('webcam');
  });
  it('after manual Stop keeps listening and accepts the next utterance without wake name', async () => {
    const entries: string[] = [];
    const controller = new EvaController({
      settingsStore: {
        get: async () => ({ ...DEFAULT_SETTINGS, followupSeconds: 60 }),
      } as never,
      secretStore: { load: async () => ({}) } as never,
      historyStore: {
        load: async () => ({ entries: [], transcript: '' }),
        save: async () => undefined,
        clear: async () => undefined,
      } as never,
      quotaStore: {
        setLimits: () => undefined,
        snapshot: async () => ({ sttUsed: 0, webUsed: 0 }),
      } as never,
      emitSnapshot: () => undefined,
      emitPlayback: () => undefined,
      emitStopPlayback: () => undefined,
      setWindowMode: () => undefined,
      setAlwaysOnTop: () => undefined,
      setStartOnLogin: () => undefined,
    });
    await controller.initialize();
    await controller.setListening(true);
    const flight = (controller as unknown as { flight: SingleFlight }).flight;
    const task = flight.run(async signal => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      entries.push('aborted');
    });
    expect(flight.busy).toBe(true);
    await controller.stop();
    await task;
    expect(entries).toEqual(['aborted']);
    expect(controller.getSnapshot().listening).toBe(true);
    expect(controller.getSnapshot().phase).toBe('ready');
    const gate = (controller as unknown as { wakeGate: WakeGate }).wakeGate;
    expect(gate.check('Расскажи дальше', 'Ева', Date.now()).accepted).toBe(true);
    await controller.setListening(false);
    expect(gate.check('Расскажи дальше', 'Ева', Date.now()).accepted).toBe(false);
  });

  it('a late result from a canceled operation cannot overwrite a fresh conversation', async () => {
    const controller = new EvaController({
      settingsStore: { get: async () => ({ ...DEFAULT_SETTINGS }) } as never,
      secretStore: { load: async () => ({}) } as never,
      historyStore: {
        load: async () => ({ entries: [], transcript: '' }),
        save: async () => undefined,
        clear: async () => undefined,
      } as never,
      quotaStore: {
        setLimits: () => undefined,
        snapshot: async () => ({ sttUsed: 0, webUsed: 0 }),
      } as never,
      emitSnapshot: () => undefined,
      emitPlayback: () => undefined,
      emitStopPlayback: () => undefined,
      setWindowMode: () => undefined,
      setAlwaysOnTop: () => undefined,
      setStartOnLogin: () => undefined,
    });
    await controller.initialize();
    await controller.setListening(true);
    const internal = controller as unknown as {
      runExclusive(work: (signal: AbortSignal) => Promise<void>): Promise<void>;
      setPhase(phase: 'thinking'): void;
    };
    let releaseOld: (() => void) | undefined;
    let releaseNew: (() => void) | undefined;
    const old = internal.runExclusive(async signal => {
      await new Promise<void>(resolve => { releaseOld = resolve; });
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
    });
    expect(controller.getSnapshot().busy).toBe(true);
    await controller.stop();
    expect(controller.getSnapshot().busy).toBe(false);
    const fresh = internal.runExclusive(async () => {
      internal.setPhase('thinking');
      await new Promise<void>(resolve => { releaseNew = resolve; });
    });
    expect(controller.getSnapshot().busy).toBe(true);
    expect(controller.getSnapshot().phase).toBe('thinking');
    releaseOld?.();
    await old;
    expect(controller.getSnapshot().busy).toBe(true);
    expect(controller.getSnapshot().phase).toBe('thinking');
    releaseNew?.();
    await fresh;
    expect(controller.getSnapshot().busy).toBe(false);
  });
  it('launches packaged Vosk from resources, never the app.asar archive', () => {
    const paths = {
      appPath: 'C:\\Program Files\\Eva\\resources\\app.asar',
      resourcesPath: 'C:\\Program Files\\Eva\\resources',
    };
    expect(voiceStopWorkingDirectory({ ...paths, packaged: true }))
      .toBe(paths.resourcesPath);
    expect(voiceStopWorkingDirectory({ ...paths, packaged: false }))
      .toBe(paths.appPath);
  });
  it('converts live microphone frames to 16kHz mono PCM for offline stop recognition', () => {
    const samples = new Float32Array(1_440);
    samples.fill(0.5);
    const buffer = toStopPcm(samples, 48_000);
    expect(buffer.byteLength).toBe(960); // 30ms × 16k samples × 2 bytes
    const view = new DataView(buffer);
    expect(view.getInt16(0, true)).toBe(16_383);
    expect(view.getInt16(958, true)).toBe(16_383);
  });

  it('allows disabling local stop recognition without changing remote STT limits', () => {
    const change = validateSettingsPatch({ voiceInterruptEnabled: false });
    expect(change.voiceInterruptEnabled).toBe(false);
    expect(Object.keys(change)).toEqual(['voiceInterruptEnabled']);
  });
  it('retries only failures establishing the TCP connection, not interrupted requests', async () => {
    const timeoutError = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
    });
    expect(isConnectFailure(timeoutError)).toBe(true);
    expect(isConnectFailure(new Error('net::ERR_CONNECTION_TIMED_OUT'))).toBe(true);
    expect(isConnectFailure(Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNRESET' },
    }))).toBe(false);

    const mocked = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    try {
      expect((await fetchWithTimeout('https://example.invalid/test', {
        method: 'POST',
        body: 'safe synthetic test',
      }, 5_000)).status).toBe(200);
      expect(mocked).toHaveBeenCalledTimes(2);
    } finally {
      mocked.mockRestore();
    }
  });

  it('does not retry a failed upload after the connection was established', async () => {
    const reset = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNRESET' },
    });
    const mocked = vi.spyOn(globalThis, 'fetch').mockRejectedValue(reset);
    try {
      await expect(fetchWithTimeout('https://example.invalid', {
        method: 'POST',
        body: 'do not duplicate billable POST',
      }, 2_000)).rejects.toBe(reset);
      expect(mocked).toHaveBeenCalledTimes(1);
    } finally {
      mocked.mockRestore();
    }
  });
  it('writes a valid mono 16-bit WAV header', () => {
    const wav = pcmS16LeToWav(new Uint8Array([1, 2, 3, 4]), 48_000);
    expect(Buffer.from(wav.subarray(0, 4)).toString('ascii')).toBe('RIFF');
    expect(Buffer.from(wav.subarray(8, 12)).toString('ascii')).toBe('WAVE');
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(48_000);
    expect(new DataView(wav.buffer).getUint16(34, true)).toBe(16);
    expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4]);
  });

  it('chunks long text without losing normalized content', () => {
    const text = 'First sentence. Second sentence has more words. Third sentence closes it.';
    const chunks = chunkText(text, 64);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.every((chunk) => chunk.length <= 64)).toBe(true);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(text);
  });

  it('only accepts a wake word at the start with an optional greeting', () => {
    let now = 10_000;
    const gate = new WakeGate(() => now);
    expect(gate.check('что думает Ева о погоде', 'Ева', 10_000).accepted).toBe(false);
    expect(gate.check('мне нравится Ева, расскажи ещё', 'Ева', 10_000).accepted).toBe(false);
    const wake = gate.check('Привет, Ева, который час', 'Ева', 10_000);
    expect(wake.accepted).toBe(true);
    expect(wake.triggeredWake).toBe(true);
    expect(wake.text).toBe('который час');
    expect(gate.check('Эй Ева погода сегодня', 'Ева', 10_000).text).toBe('погода сегодня');
  });

  it('evaluates follow-up against speech start and arms only when explicitly requested', () => {
    let now = 10_000;
    const gate = new WakeGate(() => now);
    expect(gate.check('Ева, расскажи новость', 'Ева', 9_000).accepted).toBe(true);
    expect(gate.check('и ещё одну', 'Ева', 10_500).accepted).toBe(false);

    // Playback finishes at t=20s; only speech that starts after that point and
    // before the deadline qualifies, even if STT finishes much later.
    now = 20_000;
    gate.armFollowup(5);
    now = 40_000;
    expect(gate.check('и ещё одну', 'Ева', 19_999).accepted).toBe(false);
    expect(gate.check('и ещё одну', 'Ева', 24_999).accepted).toBe(true);
    expect(gate.check('и ещё одну', 'Ева', 25_001).accepted).toBe(false);
  });

  it('routes fresh Russian questions to web search conservatively', () => {
    expect(shouldUseWebSearch('Какая сегодня погода в Софии?')).toBe(true);
    expect(shouldUseWebSearch('Расскажи последние новости')).toBe(true);
    expect(shouldUseWebSearch('Какой сегодня праздник?')).toBe(true);
    expect(shouldUseWebSearch('Поищи в интернете расписание')).toBe(true);
    expect(shouldUseWebSearch('Загугли это')).toBe(true);
    expect(shouldUseWebSearch('Объясни, как работает трансформер')).toBe(false);
    expect(shouldUseWebSearch('Который час?')).toBe(false);
  });

  it('keeps only five completed conversation turns and resets on persona changes', () => {
    const memory = new ConversationMemory(5);
    for (let i = 1; i <= 6; i += 1) memory.commit(`user ${i}`, `assistant ${i}`);
    expect(memory.messages()).toHaveLength(10);
    expect(memory.messages()[0]).toEqual({ role: 'user', content: 'user 2' });
    expect(memory.messages().at(-1)).toEqual({ role: 'assistant', content: 'assistant 6' });

    expect(memory.resetIfPersonaChanged('persona-a', 'persona-a')).toBe(false);
    expect(memory.messages()).toHaveLength(10);
    expect(memory.resetIfPersonaChanged('persona-a', 'persona-b')).toBe(true);
    expect(memory.messages()).toEqual([]);
  });

  it('does not commit an aborted conversation turn', () => {
    const memory = new ConversationMemory(5);
    const controller = new AbortController();
    controller.abort();
    expect(memory.commitCompleted('а почему?', 'потому что', controller.signal)).toBe(false);
    expect(memory.messages()).toEqual([]);
    expect(memory.commitCompleted('а почему?', 'потому что')).toBe(true);
    expect(memory.messages()).toEqual([
      { role: 'user', content: 'а почему?' },
      { role: 'assistant', content: 'потому что' },
    ]);
  });

  it('builds bounded multi-turn Responses input and enforces web cost/search controls', () => {
    const history = [
      { role: 'user' as const, content: 'Расскажи про Софию' },
      { role: 'assistant' as const, content: 'София — столица Болгарии.' },
    ];
    const payload = buildAssistantRequestPayload('А какая погода сегодня?', {
      persona: 'Ты — Ева.',
      model: 'gpt-5-mini',
      reasoningEffort: 'medium',
      timezone: 'Europe/Sofia',
      city: 'София',
      enableWebSearch: true,
      history,
    }, true, 'instructions');

    expect(payload.input).toEqual([
      ...history,
      { role: 'user', content: 'А какая погода сегодня?' },
    ]);
    expect(payload.store).toBe(false);
    expect(payload.max_output_tokens).toBe(800);
    expect(payload.reasoning).toEqual({ effort: 'low' });
    expect(payload.tools).toEqual([{ type: 'web_search' }]);
    expect(payload.tool_choice).toBe('required');
    expect(payload.include).toEqual(['web_search_call.action.sources']);
  });

  it('keeps configured reasoning and no tool choice on non-web Responses requests', () => {
    const payload = buildAssistantRequestPayload('Объясни замыкания', {
      persona: 'Ты — Ева.',
      model: 'gpt-5-mini',
      reasoningEffort: 'medium',
      timezone: 'Europe/Sofia',
      city: '',
      enableWebSearch: false,
      history: [],
    }, false, 'instructions');
    expect(payload.reasoning).toEqual({ effort: 'medium' });
    expect(payload.store).toBe(false);
    expect(payload).not.toHaveProperty('tools');
    expect(payload).not.toHaveProperty('tool_choice');
  });

  it('extracts HTTPS citations and web-search action sources without duplicates', () => {
    const response = {
      output: [
        {
          content: [{
            annotations: [
              { type: 'url_citation', url: 'https://example.com/a' },
              { type: 'url_citation', url_citation: { url: 'https://example.com/b' } },
              { type: 'url_citation', url: 'http://example.com/insecure' },
            ],
          }],
        },
        {
          type: 'web_search_call',
          action: {
            sources: [
              { type: 'url', url: 'https://example.com/a' },
              { type: 'url', url: 'https://example.org/c' },
            ],
          },
        },
      ],
    };
    expect(extractSourceUrls(response)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
      'https://example.org/c',
    ]);
    expect(hasWebSearchCall(response)).toBe(true);
  });

  it('does not expose citation URLs as fresh sources without a web_search_call', () => {
    const response = {
      output: [{
        content: [{
          annotations: [{ type: 'url_citation', url: 'https://example.com/not-fresh' }],
        }],
      }],
    };
    expect(hasWebSearchCall(response)).toBe(false);
    expect(extractSourceUrls(response)).toEqual([]);
  });

  it('answers simple Russian local clock/date intents without model routing', () => {
    const now = new Date('2026-11-04T00:30:00.000Z');
    expect(answerLocalDateTime('Который час?', 'Europe/Sofia', now)).toContain('02:30');
    const date = answerLocalDateTime('Какое сегодня число?', 'Europe/Sofia', now);
    expect(date).toMatch(/4\s+ноября\s+2026/iu);
    expect(answerLocalDateTime('Какой сегодня праздник?', 'Europe/Sofia', now)).toBeUndefined();
  });

  it('persists quota counters and rolls local windows', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'eva-quota-'));
    try {
      const path = join(folder, 'quota.json');
      let now = new Date(2026, 10, 4, 1, 20, 0);
      const store = new QuotaStore(path, 2, 1, () => new Date(now));
      await store.consume('web');
      await store.consume('stt');
      await expect(store.consume('stt')).rejects.toBeInstanceOf(QuotaExceededError);
      const persisted = JSON.parse(await readFile(path, 'utf8')) as {
        web: { count: number };
        stt: { count: number };
      };
      expect(persisted.web.count).toBe(1);
      expect(persisted.stt.count).toBe(1);

      store.setLimits(3, 2);
      await store.consume('stt');
      expect((await store.snapshot()).sttUsed).toBe(2);

      const reloaded = new QuotaStore(path, 3, 2, () => new Date(now));
      expect((await reloaded.snapshot()).webUsed).toBe(1);
      now = new Date(2026, 10, 4, 2, 0, 0);
      expect((await reloaded.snapshot()).sttUsed).toBe(0);
      now = new Date(2026, 10, 5, 0, 0, 0);
      expect((await reloaded.snapshot()).webUsed).toBe(0);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('stores and clears local transcript history explicitly', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'eva-history-'));
    try {
      const path = join(folder, 'history.json');
      const store = new HistoryStore(path);
      await store.save({
        transcript: 'Ева, привет',
        entries: [{
          id: 'entry-1',
          timestamp: 1_700_000_000_000,
          kind: 'STT',
          text: 'Ева, привет',
        }],
      });
      expect(await store.load()).toEqual({
        transcript: 'Ева, привет',
        entries: [{
          id: 'entry-1',
          timestamp: 1_700_000_000_000,
          kind: 'STT',
          text: 'Ева, привет',
        }],
      });
      await store.clear();
      expect(await store.load()).toEqual({ entries: [], transcript: '' });

      await syncHistoryPersistence(store, true, {
        transcript: 'сохранять разрешено',
        entries: [],
      });
      expect((await store.load()).transcript).toBe('сохранять разрешено');
      await syncHistoryPersistence(store, false, {
        transcript: 'это не должно остаться на диске',
        entries: [],
      });
      expect(await store.load()).toEqual({ entries: [], transcript: '' });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('resolves playback acknowledgements and frees waiters on stop', async () => {
    const packets: Array<{ id: string; audio: string }> = [];
    let stops = 0;
    const playback = new PlaybackCoordinator(
      (id, audio) => packets.push({ id, audio }),
      () => {
        stops += 1;
      },
    );
    const first = playback.play(new Uint8Array([1, 2]));
    expect(packets).toHaveLength(1);
    expect(playback.acknowledge(packets[0].id)).toBe(true);
    await first;

    const second = playback.play(new Uint8Array([3, 4]));
    playback.stop();
    await expect(second).rejects.toThrow('Playback stopped');
    expect(stops).toBe(1);
    expect(playback.waiting).toBe(false);
  });

  it('does not mistake an audio-device error for successful playback', async () => {
    const packets: string[] = [];
    const playback = new PlaybackCoordinator((id) => packets.push(id), () => undefined);
    const first = playback.play(new Uint8Array([1, 2, 3]));
    expect(playback.waiting).toBe(true);
    expect(playback.fail('not-the-active-packet', 'wrong audio')).toBe(false);
    expect(playback.waiting).toBe(true);
    expect(playback.fail(packets[0], 'Ошибка воспроизведения звука (код 4)')).toBe(true);
    await expect(first).rejects.toBeInstanceOf(PlaybackFailure);
    expect(playback.waiting).toBe(false);
    expect(playback.acknowledge(packets[0])).toBe(false);

    // The application can produce the next voice response after a failure.
    const next = playback.play(new Uint8Array([4, 5]));
    expect(playback.acknowledge(packets[1])).toBe(true);
    await expect(next).resolves.toBeUndefined();
  });

  it('unblocks a silent/hung player instead of leaving the microphone inactive indefinitely', async () => {
    vi.useFakeTimers();
    try {
      let stopped = 0;
      const playback = new PlaybackCoordinator(() => undefined, () => { stopped += 1; });
      const wav = pcmS16LeToWav(new Uint8Array(16_000 * 2), 16_000);
      expect(playbackDeadlineMs(wav)).toBe(21_000);
      const task = playback.play(wav);
      const failure = expect(task).rejects.toBeInstanceOf(PlaybackFailure);
      await vi.advanceTimersByTimeAsync(21_001);
      await failure;
      expect(stopped).toBe(1);
      expect(playback.waiting).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries transient microphone failures instead of treating them as permission denial', () => {
    expect(isMicrophonePermissionDenied(new DOMException('Busy', 'NotReadableError'))).toBe(false);
    expect(isMicrophonePermissionDenied(new DOMException('Disconnected', 'NotFoundError'))).toBe(false);
    expect(isMicrophonePermissionDenied(new Error('Audio context unexpectedly closed'))).toBe(false);
    expect(isMicrophonePermissionDenied(new DOMException('Permission denied', 'NotAllowedError'))).toBe(true);
    expect(isMicrophonePermissionDenied(new DOMException('Denied', 'SecurityError'))).toBe(true);
  });

  it('immediately unlocks after Stop, but stale tasks cannot release a newer task', async () => {
    const flight = new SingleFlight();
    let release: (() => void) | undefined;
    let releaseNext: (() => void) | undefined;
    const active = flight.run(async (signal) => {
      await new Promise<void>((resolve) => {
        release = resolve;
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      expect(signal.aborted).toBe(true);
    });
    flight.stop();
    expect(flight.busy).toBe(false);
    const next = flight.run(() => new Promise<void>(resolve => { releaseNext = resolve; }));
    expect(flight.busy).toBe(true);
    release?.();
    await active;
    expect(flight.busy).toBe(true); // old task cannot release new task
    releaseNext?.();
    await next;
    expect(flight.busy).toBe(false);
  });

  it('rejects unknown settings and validates quota/time-zone fields', () => {
    expect(validateSettingsPatch({ webDailyLimit: 12, sttLimit: 24, timezone: 'Europe/Sofia' })).toEqual({
      webDailyLimit: 12,
      sttLimit: 24,
      timezone: 'Europe/Sofia',
    });
    expect(() => validateSettingsPatch({ openaiApiKey: 'secret' })).toThrow('Unknown setting');
    expect(() => validateSettingsPatch({ timezone: 'not/a-real-zone' })).toThrow('valid IANA time zone');
  });

  it('allows only own-main-frame audio permission requests', () => {
    const rendererUrl = 'http://127.0.0.1:5173/';
    expect(isAllowedMicrophoneRequest('media', {
      isMainFrame: true,
      requestingUrl: rendererUrl,
      mediaTypes: ['audio'],
    }, rendererUrl)).toBe(true);
    expect(isAllowedMicrophoneRequest('media', {
      isMainFrame: true,
      requestingUrl: rendererUrl,
      mediaTypes: ['audio', 'video'],
    }, rendererUrl)).toBe(false);
    expect(isAllowedMicrophoneRequest('media', {
      isMainFrame: false,
      requestingUrl: rendererUrl,
      mediaTypes: ['audio'],
    }, rendererUrl)).toBe(false);
    expect(isAllowedMicrophoneCheck('media', {
      isMainFrame: true,
      requestingUrl: rendererUrl,
      mediaType: 'audio',
    }, rendererUrl)).toBe(true);
    expect(isAllowedMicrophoneCheck('media', {
      isMainFrame: true,
      requestingUrl: rendererUrl,
      mediaType: 'video',
    }, rendererUrl)).toBe(false);
  });
});
