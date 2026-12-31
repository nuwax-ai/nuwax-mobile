import BuildProfile from 'BuildProfile'
import { abilityAccessCtrl, Permissions, bundleManager, common, UIAbility, wantAgent } from '@kit.AbilityKit'
import { http, webSocket } from '@kit.NetworkKit'
import { util } from '@kit.ArkTS'
import { asset } from '@kit.AssetStoreKit'
import { pushService, pushCommon } from '@kit.PushKit'
import { voipCall } from '@kit.CallServiceKit'
import { call, observer, sim } from '@kit.TelephonyKit'
import { backgroundTaskManager } from '@kit.BackgroundTasksKit'
import { image } from '@kit.ImageKit'
import { audio } from '@kit.AudioKit'
import { media } from '@kit.MediaKit'
import { vibrator } from '@kit.SensorServiceKit'
import { webview } from '@kit.ArkWeb'
import { BusinessError } from '@kit.BasicServicesKit'
import { promptAction } from '@kit.ArkUI'

/** 来电/会议邀请在震动模式下由端上循环震动，usage 与系统来电一致。 */
const INCOMING_VIBRATION_ATTRIBUTE: vibrator.VibrateAttribute = { usage: 'ring' }
const CONNECTED_VIBRATION_ATTRIBUTE: vibrator.VibrateAttribute = { usage: 'communication' }

export interface CallData {
  callId: string; convId: string; version: number; state: string; callerId: string; calleeId: string;
  callerDeviceId: string; acceptedDeviceId: string; mediaType: string; displayName: string;
  callerDisplayName?: string; calleeDisplayName?: string;
  callerAvatar?: string; calleeAvatar?: string;
  connectExpiresAt?: number; prepareExpiresAt?: number; expiresAt: number; connectedAt: number; reason: string;
  serverUrl?: string; participantToken?: string;
  protocol?: string; roomName?: string; msgId?: string; wsUrl?: string; token?: string;
  convType?: number; peerUserId?: string; peerName?: string; peerAvatar?: string;
  msgType?: string; senderType?: number; senderId?: string; senderName?: string; senderAvatar?: string; msgStatus?: number; sendTime?: number;
  body?: InvitationBody; eventType?: string; payload?: SignalBody;
  heartbeatInterval?: number; seq?: number; status?: number;
}
interface InvitationBody {
  callId: string; roomName: string; mediaType: string;
  inviteId?: string; title?: string; passcode?: string; silent?: boolean;
}
interface MeetingInvitation {
  inviteId: string; convId: string; msgId: string; roomName: string;
  title: string; passcode: string;
}
interface ResolvedIncoming { call?: CallData; meeting?: MeetingInvitation; callerAvatar?: string; callerName?: string }
interface IncomingIdentity { callerName: string; picture: image.PixelMap | null; invalid: boolean }
interface SignalBody { callId?: string; convId?: string; msgId?: string; userId?: string; reason?: string }
interface ImFrame { op: number; body: CallData }
interface CallAudioRouting {
  callId: string
  session: audio.AudioSessionManager
  previousDevice: audio.DeviceType
  previousMediaDevice?: audio.AudioDeviceDescriptor
  enhanced?: audio.AudioDeviceEnhanceManager
  enhancedSelected: boolean
  ownsSession: boolean
  currentDevice?: audio.DeviceType
  listener: (event: audio.CurrentOutputDeviceChangedEvent) => void
}
export class VoipBusinessPolicy {
  static ringDeadline(sendTime: number | undefined, now: number): number {
    return Math.min(sendTime && Number.isFinite(sendTime) && sendTime > 0 ? sendTime : now, now) + 60000
  }
  static isAuthenticationFailure(status: number): boolean { return status === 401 || status === 403 }
  static endAction(caller: boolean, state: string, reason: string): string {
    if (['remoteEnded', 'remoteCancelled', 'answeredElsewhere', 'sessionChanged'].includes(reason)) return ''
    if (caller && ['ringing', 'connecting'].includes(state)) return '/ended'
    if (!caller && ((reason === 'rejected' && state === 'ringing') ||
      (reason === 'busy' && ['ringing', 'connecting'].includes(state)))) return '/declined'
    return ''
  }
}
interface Configuration {
  scope: string; apiBaseUrl: string; accessToken: string; deviceId: string; userId: string;
  development: boolean; qaAccepted: boolean; businessEnabled?: boolean; protocol?: string; callLabel: string; labels?: Record<string, string>;
  pushEnvironment?: string; pushBusinessEnvironment?: string; background?: boolean;
}
interface Command {
  op: string; convId?: string; msgId?: string; route?: string; scope?: string; callId?: string; snapshot?: CallData; action?: string;
  accessToken?: string; answerMediaType?: string; enabled?: boolean; hidden?: boolean; senderAvatar?: string; roomName?: string; title?: string; detail?: string;
}
interface Envelope { code: string; data: CallData }
interface MediaEvent { type: string; callId?: string; code?: string; enabled?: boolean; fatal?: boolean; released?: boolean }
interface CallEvent extends MediaEvent {
  scope: string; snapshot?: CallData; reason?: string; nativeIncomingUI?: boolean; systemRingingOnly?: boolean;
  selected?: string;
  action?: string; inviteId?: string; convId?: string; msgId?: string; roomName?: string;
  title?: string; mediaType?: string; passcode?: string; handoffExpiresAt?: number;
  callerName?: string; callerAvatar?: string;
  stage?: string; result?: string; category?: string; background?: boolean; count?: number; observedAt?: number;
  mediaAttempt?: number; tx?: number; signal?: number; rx?: number;
}
interface PushInvitation {
  type?: string; scene?: string; callId: string; convId: string; msgId: string;
  calleeId: string; expiresAt: number; mediaType: string; displayName?: string; inviteId?: string; senderAvatar?: string;
  pushEnvironment?: string;
  // Event meeting invites have no IM message; these fields carry the invitation itself.
  inviteSource?: string; roomName?: string; title?: string; passcode?: string; callerId?: string;
}
interface PushDelivery { callId: string; data: string; header?: string }
interface PendingIncoming {
  invite: PushInvitation; nativeId: string; timer: number; action: string; answerMediaType: string;
  meeting?: MeetingInvitation; ringtoneMuted?: boolean; meetingStatusTimer?: number; microphoneEnabled?: boolean;
}
interface PendingSystemAnswer { callId: string; mediaType: string }
interface IncomingControlDelay { callId: string; requestId: number }
interface IncomingRingtone {
  callId: string; player?: media.AVPlayer; closeSource?: () => void; vibrationTimer?: number;
}
interface OutgoingRingtone {
  callId: string; timer: number; player?: media.AVPlayer; closeSource?: () => void;
}

/** This module owns the media Ability and control stream; neither belongs to a UTS page. */
export class VoipBridge {
  static context: common.UIAbilityContext | null = null
  static mediaContext: common.UIAbilityContext | null = null
  static closingMediaContext: common.UIAbilityContext | null = null
  static mediaForeground = false
  static mediaContentLoaded = false
  private static pendingSystemAnswer: PendingSystemAnswer | null = null
  static nativeVoiceStart: ((context: common.UIAbilityContext, callId: string,
    endpoint: string, token: string) => Promise<void>) | null = null
  static nativeVoiceStop: (() => Promise<void>) | null = null
  static nativeVoiceMute: ((muted: boolean) => void) | null = null
  static nativeVoiceCallId = ''
  private static nativeVoiceStartup: Promise<void> | null = null
  private static nativeVoiceHandoff: Promise<void> | null = null
  private static nativeVoiceHandoffId = ''
  private static nativeHandoffCallId = ''
  static readonly nativeVoiceTestOrigin = 'https://testagent.xspaceagi.com'
  static configuration: Configuration | null = null
  static current: CallData | null = null
  private static cellularCallObservers: ((info: observer.CallStateInfo) => void)[] = []
  static controller: webview.WebviewController | null = null
  static background = true
  static mediaReady = false
  static connected = false
  static reconnecting = false
  static peerReady = false
  static mediaIssues: Map<string, string> = new Map()
  static lastMediaEndReason = ''
  static microphone = true
  static speakerEnabled = false
  static audioRoute = ''
  static audioRoutePending = false
  private static audioRouteChosen = false
  private static audioRouteSerial = 0
  private static audioRouteWork: Promise<void> = Promise.resolve()
  private static callAudioRouting: CallAudioRouting | undefined
  static camera = false
  static cameraSwitching = false
  static remoteVideo = false
  static mediaVisibilityChanged?: (foreground: boolean) => void
  static generation = 0
  static mediaId = ''
  static nativeId = ''
  static answeredNativeId = ''
  static pendingIncoming: PendingIncoming | null = null
  private static incomingControlDelay: IncomingControlDelay | null = null
  private static imControlDeadline = 0
  private static incomingRingtone: IncomingRingtone | null = null
  private static ringtoneRelease: Promise<void> = Promise.resolve()
  private static outgoingRingtone: OutgoingRingtone | null = null
  private static outgoingRingtoneRelease: Promise<void> = Promise.resolve()
  static terminal: Set<string> = new Set()
  static reportedInvitations: Set<string> = new Set()
  private static handledMeetingMessages: Set<string> = new Set()
  static queue: CallEvent[] = []
  static diagnosticQueue: CallEvent[] = []
  static diagnosticEnabled = false
  static diagnosticDropped = 0
  static setDiagnosticEnabled(enabled: boolean): void {
    VoipBridge.diagnosticEnabled = enabled
    if (!enabled) { VoipBridge.diagnosticQueue = []; VoipBridge.diagnosticDropped = 0 }
  }
  static diagnosticCategory(type: string): string {
    return ['snapshot', 'localEnded', 'meetingInvite', 'meetingInviteSignal', 'busyIncoming', 'error', 'connected', 'openPage'].includes(type) ? type : 'other'
  }
  static diagnostic(stage: string, result: string, action: string = 'none', category: string = 'other'): void {
    if (!VoipBridge.diagnosticEnabled) return
    VoipBridge.queueDiagnostic({ type: 'nativeDiagnostic', scope: VoipBridge.configuration?.scope ?? '',
      stage, result, action, category, background: VoipBridge.background, observedAt: Date.now() })
  }
  static microphoneDiagnostic(result: string, mediaAttempt: number, tx?: number, signal?: number, rx?: number): void {
    if (!VoipBridge.diagnosticEnabled) return
    VoipBridge.queueDiagnostic({ type: 'nativeDiagnostic', scope: VoipBridge.configuration?.scope ?? '',
      stage: 'microphone', result, mediaAttempt, tx, signal, rx,
      background: VoipBridge.background && !VoipBridge.mediaForeground, observedAt: Date.now() })
  }
  private static queueDiagnostic(event: CallEvent): void {
    VoipBridge.diagnosticQueue.push(event)
    if (VoipBridge.diagnosticQueue.length > 128) { VoipBridge.diagnosticQueue.shift(); VoipBridge.diagnosticDropped++ }
  }
  static commands: string[] = []
  static socket: webSocket.WebSocket | null = null
  static heartbeat = -1
  static stream: http.HttpRequest | null = null
  static business(): boolean { return VoipBridge.configuration?.protocol === 'im-voip-v1' }
  static parse(text: string): CallData {
    return JSON.parse(text.replace(/("(?:convId|msgId|senderId|userId|peerUserId)"\s*:\s*)([0-9]{16,})(?=[,}\s])/g, '$1"$2"')) as CallData
  }
  static retry = -1
  static expiry = -1
  static cursor = ''
  static readySent = false
  static answering = ''
  static taskWork: Promise<void> = Promise.resolve()
  static taskCallId = ''
  static taskContext: common.UIAbilityContext | null = null
  static systemRegistered = false
  static ability: UIAbility | null = null
  static listeners: Array<() => void> = []
  static readonly prefix = '/api/instant-message/calls'
  static readonly legacySessionAlias = new util.TextEncoder().encodeInto('nuwax-voip-context')
  static readonly sessionAlias = new util.TextEncoder().encodeInto('nuwax-voip-context-v2')
  static readonly sessionSecretBytes = 1024
  static readonly sessionLabelBytes = 2048
  static readonly sessionLabels: asset.Tag[] = [
    asset.Tag.DATA_LABEL_NORMAL_1, asset.Tag.DATA_LABEL_NORMAL_2,
    asset.Tag.DATA_LABEL_NORMAL_3, asset.Tag.DATA_LABEL_NORMAL_4
  ]

  static emit(type: string, code: string = '', snapshot?: CallData, reason: string = '', enabled?: boolean): void {
    const event: CallEvent = { type, code, scope: VoipBridge.configuration?.scope ?? '',
      callId: VoipBridge.current?.callId ?? '', snapshot, reason, enabled,
      nativeIncomingUI: !!VoipBridge.nativeId && snapshot !== undefined && snapshot.calleeId === VoipBridge.configuration?.userId,
      systemRingingOnly: !!VoipBridge.nativeId && snapshot?.state === 'ringing' && snapshot.calleeId === VoipBridge.configuration?.userId,
      selected: type === 'audioRoute' ? VoipBridge.audioRoute : undefined }
    VoipBridge.queue.push(event)
    if (VoipBridge.queue.length > 256) { const removed = VoipBridge.queue.shift(); if (removed) VoipBridge.diagnostic('queue', 'overflow', 'none', VoipBridge.diagnosticCategory(removed.type)) }
    VoipBridge.listeners.forEach(callback => callback())
  }
  static drain(): string {
    const events = VoipBridge.queue.concat(VoipBridge.diagnosticQueue)
    if (VoipBridge.diagnosticDropped > 0) events.push({ type: 'nativeDiagnostic', scope: VoipBridge.configuration?.scope ?? '',
      stage: 'diagnostic_queue', result: 'overflow', count: VoipBridge.diagnosticDropped, observedAt: Date.now() })
    const result = JSON.stringify(events); VoipBridge.queue = []; VoipBridge.diagnosticQueue = []; VoipBridge.diagnosticDropped = 0
    return result
  }
  static supportsMeetingPush(): boolean {
    return VoipBridge.business() && VoipBridge.configuration?.apiBaseUrl.startsWith('https://') === true
  }
  static meetingInviteState(msgId: string): string {
    if (!msgId || !VoipBridge.supportsMeetingPush()) return ''
    if (VoipBridge.handledMeetingMessages.has(msgId)) return 'handled'
    const pending = VoipBridge.pendingIncoming
    return pending && pending.invite.scene === 'meeting' && pending.invite.msgId === msgId ? 'pending' : ''
  }
  static execute(raw: string): void {
    try {
      const command = JSON.parse(raw) as Command
      if (command.op === 'reset') { VoipBridge.reset(); return }
      if (command.op === 'initialize') { VoipBridge.initialize(JSON.parse(raw) as Configuration); return }
      if (command.scope !== VoipBridge.configuration?.scope) return
      if (command.op === 'refreshAccessToken') {
        const config = VoipBridge.configuration
        const token = command.accessToken
        if (config && token) { config.accessToken = token; VoipBridge.saveSession(config) }
        return
      }
      if (command.op === 'meetingInviteHandled') {
        if (command.msgId && VoipBridge.supportsMeetingPush()) {
          VoipBridge.markMeetingInviteHandled(command.msgId)
        }
        return
      }
      if (command.op === 'dismissMeetingInvite') {
        VoipBridge.dismissMeetingInvite(command.roomName ?? '')
        return
      }
      if (command.op === 'mediaHint') {
        if (!VoipBridge.current || !VoipBridge.mediaForeground ||
          !['ringing', 'connecting', 'active'].includes(VoipBridge.current.state)) return
        const title = (command.title ?? '').trim().slice(0, 60)
        const detail = (command.detail ?? '').trim().slice(0, 120)
        const message = [title, detail].filter((value: string): boolean => value.length > 0).join('：')
        if (message.length > 0) promptAction.showToast({ message })
        return
      }
      if (['action', 'microphone', 'camera', 'speaker', 'audioRoute', 'switchCamera'].includes(command.op) && command.callId !== VoipBridge.current?.callId) return
      if (command.op === 'invitation' && VoipBridge.business()) {
        VoipBridge.notificationMessage(command.convId, command.msgId, command.callId)
          .then((message): void => {
            if (message == null) return
            VoipBridge.receiveInvitation(message, command.senderAvatar ?? '')
              .catch(() => VoipBridge.emit('error', 'CALL_INVITATION_FAILED'))
          }).catch(() => VoipBridge.emit('error', 'CALL_INVITATION_FAILED'))
        return
      }
      if (command.op === 'watch' && command.snapshot) VoipBridge.adopt(command.snapshot)
      else if (command.op === 'ringback' && command.callId) {
        if (command.enabled === true) VoipBridge.startOutgoingRingtone(command.callId)
        else VoipBridge.stopOutgoingRingtone(command.callId)
      }
      else if (command.op === 'action') VoipBridge.action(command.action ?? '', command.answerMediaType ?? 'audio')
      else if (command.op === 'audioRoute') {
        if (command.route === 'speaker' || command.route === 'earpiece' || command.route === 'auto') VoipBridge.speaker(command.route === 'speaker')
        else VoipBridge.emit('error', 'CALL_AUDIO_ROUTE_UNAVAILABLE')
      }
      else if (command.op === 'speaker') VoipBridge.speaker(command.enabled === true)
      else if (command.op === 'showMedia') VoipBridge.showMedia()
      else if (command.op === 'microphone') VoipBridge.setMicrophone(command.enabled === true)
      else if (command.op === 'camera') VoipBridge.setCamera(command.enabled === true)
      else if (command.op === 'switchCamera') VoipBridge.switchCamera()
      else if (command.op === 'background') {
        VoipBridge.background = command.hidden === true
        const pending = VoipBridge.pendingIncoming
        const call = VoipBridge.current
        if (pending) VoipBridge.keepIncomingControl(pending.invite.callId)
        else if (call?.state === 'ringing' && call.calleeId === VoipBridge.configuration?.userId) {
          VoipBridge.keepIncomingControl(call.callId)
        }
        VoipBridge.syncOutgoingRingtone()
        // EntryAbility hiding while the call Ability opens is not a camera-background event.
        if (VoipBridge.mediaContext == null) VoipBridge.media(raw)
      }
      else VoipBridge.media(raw)
    } catch (_) { VoipBridge.emit('error', 'CALL_NATIVE_FAILED') }
  }
  static initialize(config: Configuration, restoring: boolean = false): void {
    if ((!config.development && !config.qaAccepted && !config.businessEnabled) || !config.accessToken || !config.userId ||
      (!config.apiBaseUrl.startsWith('https://') && !(config.development && config.apiBaseUrl.startsWith('http://')))) return
    if (config.development && !BuildProfile.DEBUG) return
    const previous = VoipBridge.configuration
    if (previous && (previous.userId !== config.userId || previous.apiBaseUrl !== config.apiBaseUrl || previous.deviceId !== config.deviceId)) VoipBridge.reset()
    VoipBridge.configuration = config
    if (previous) {
      // A lock-screen answer may arrive before the UI runtime assigns a new event scope.
      VoipBridge.queue.forEach(event => {
        if (event.type === 'meetingInvite' && event.scope === previous.scope) event.scope = config.scope
      })
    }
    VoipBridge.background = restoring || config.background === true
    if (!restoring) VoipBridge.saveSession(config)
    if (!VoipBridge.systemRegistered) {
      voipCall.on('voipCallUiEvent', info => VoipBridge.systemEvent(info))
      VoipBridge.systemRegistered = true
    }
    VoipBridge.startStream()
    const run = VoipBridge.generation
    if (!VoipBridge.business()) pushService.getToken().then(async token => {
      if (run !== VoipBridge.generation || VoipBridge.configuration !== config) return
      const bundleId = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).name
      await VoipBridge.request('/devices', JSON.stringify({ channel: 'harmonyPush', token, bundleId,
        environment: config.pushEnvironment ?? (config.development ? 'development' : 'production') }))
    }).catch(() => {})
    if (VoipBridge.current) {
      VoipBridge.emit('snapshot', '', VoipBridge.current)
      VoipBridge.emit('speaker', '', undefined, '', VoipBridge.speakerEnabled)
      VoipBridge.emit('audioRoute')
      VoipBridge.emit('audioRoutePending', '', undefined, '', VoipBridge.audioRoutePending)
      VoipBridge.emit('remoteVideo', '', undefined, '', VoipBridge.remoteVideo)
      VoipBridge.emit('cameraSwitching', '', undefined, '', VoipBridge.cameraSwitching)
      if (VoipBridge.connected) VoipBridge.emit('connected')
      if (VoipBridge.peerReady) VoipBridge.emit('peerMediaReady')
      VoipBridge.emit('microphone', '', undefined, '', VoipBridge.microphone)
      VoipBridge.emit('camera', '', undefined, '', VoipBridge.camera)
      VoipBridge.mediaIssues.forEach((code: string, device: string) => VoipBridge.emit(device, code))
    }
  }
  static sessionQuery(encrypted: boolean): asset.AssetMap {
    const query: asset.AssetMap = new Map()
    query.set(asset.Tag.ALIAS, encrypted ? VoipBridge.sessionAlias : VoipBridge.legacySessionAlias)
    if (encrypted) query.set(asset.Tag.REQUIRE_ATTR_ENCRYPTED, true)
    return query
  }
  static saveSession(config: Configuration): void {
    const bytes = new util.TextEncoder().encodeInto(JSON.stringify(config))
    const firstBytes = VoipBridge.sessionSecretBytes - 1
    const remaining = Math.ceil(Math.max(0, bytes.length - firstBytes) / VoipBridge.sessionLabelBytes)
    if (remaining > VoipBridge.sessionLabels.length) {
      VoipBridge.emit('error', 'CALL_SECURE_STORAGE_FAILED')
      return
    }
    // Store all segments in one encrypted asset. The first byte records how many labels the session needs.
    const secret = new Uint8Array(Math.min(bytes.length, firstBytes) + 1)
    secret[0] = remaining
    secret.set(bytes.subarray(0, firstBytes), 1)
    const attributes = VoipBridge.sessionQuery(true)
    attributes.set(asset.Tag.SECRET, secret)
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED)
    attributes.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE)
    attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER)
    for (let i = 0; i < remaining; i++) {
      const offset = firstBytes + i * VoipBridge.sessionLabelBytes
      attributes.set(VoipBridge.sessionLabels[i], bytes.slice(offset, offset + VoipBridge.sessionLabelBytes))
    }
    try {
      asset.addSync(attributes)
    } catch (error) {
      VoipBridge.emit('error', 'CALL_SECURE_STORAGE_FAILED')
    }
  }
  static readSession(encrypted: boolean): Configuration | null {
    const query = VoipBridge.sessionQuery(encrypted)
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
    let item: asset.AssetMap | undefined
    try {
      item = asset.querySync(query)[0]
    } catch (error) {
      const reason = error as BusinessError
      if (reason.code === 24000002) return null
      throw new Error('CALL_SECURE_STORAGE_FAILED')
    }
    const secret = item?.get(asset.Tag.SECRET) as Uint8Array | undefined
    if (!secret?.length) return null
    const decoder = new util.TextDecoder()
    if (!encrypted) return JSON.parse(decoder.decodeWithStream(secret)) as Configuration
    const remaining = secret[0]
    if (remaining > VoipBridge.sessionLabels.length) return null
    const bytes = new Uint8Array(secret.length - 1 + remaining * VoipBridge.sessionLabelBytes)
    bytes.set(secret.subarray(1))
    let offset = secret.length - 1
    for (let i = 0; i < remaining; i++) {
      const segment = item?.get(VoipBridge.sessionLabels[i]) as Uint8Array | undefined
      if (!segment?.length || segment.length > VoipBridge.sessionLabelBytes) return null
      bytes.set(segment, offset)
      offset += segment.length
    }
    return JSON.parse(decoder.decodeWithStream(bytes.subarray(0, offset))) as Configuration
  }
  static restore(): void {
    if (VoipBridge.configuration) return
    try {
      const config = VoipBridge.readSession(true) ?? VoipBridge.readSession(false)
      if (config) {
        VoipBridge.initialize(config, true)
      }
    } catch (_) {}
  }
  /** Called synchronously at EntryAbility.onCreate, before any await or other push receiver. */
  static bindPush(ability: UIAbility): void {
    if (VoipBridge.ability === ability) return
    VoipBridge.context = ability.context
    try {
      pushService.receiveMessage('VoIP', ability, payload => {
        const info = payload as pushCommon.VoIPInfo
        VoipBridge.incoming(info).catch(() => VoipBridge.emit('error', 'CALL_INVITATION_FAILED'))
      })
      VoipBridge.ability = ability
    } catch (error) {
      VoipBridge.emit('error', 'CALL_PUSH_REGISTRATION_FAILED')
    }
    VoipBridge.restore()
  }
  static async request(path: string, body: string = '', absolute: boolean = false, captured: Configuration | null = null): Promise<CallData> {
    const run = VoipBridge.generation, config = captured ?? VoipBridge.configuration
    if (!config) throw new Error('CALL_UNAUTHENTICATED')
    const token = config.accessToken
    const connection = http.createHttp()
    try {
      const response = await connection.request(config.apiBaseUrl + (absolute ? '' : VoipBridge.prefix) + path, {
        method: body ? http.RequestMethod.POST : http.RequestMethod.GET,
        header: { 'Authorization': `Bearer ${token}`, 'X-Call-Device-Id': config.deviceId, 'Content-Type': 'application/json' },
        extraData: body, connectTimeout: 4000, readTimeout: 4000, expectDataType: http.HttpDataType.STRING,
      })
      if (captured === null && run === VoipBridge.generation && token === VoipBridge.configuration?.accessToken && VoipBusinessPolicy.isAuthenticationFailure(response.responseCode)) {
        const event: CallEvent = { type: 'localEnded', scope: config.scope, callId: VoipBridge.current?.callId, reason: 'sessionExpired' }
        VoipBridge.reset(); VoipBridge.queue.push(event)
        throw new Error('CALL_SESSION_EXPIRED')
      }
      const envelope = JSON.parse((response.result as string).replace(/("(?:convId|msgId|senderId|userId|peerUserId)"\s*:\s*)([0-9]{16,})(?=[,}\s])/g, '$1"$2"')) as Envelope
      if ((captured === null && run !== VoipBridge.generation) || response.responseCode !== 200 || envelope.code !== '0000') throw new Error('CALL_ACTION_FAILED')
      return envelope.data
    } catch (error) {
      throw new Error((error as BusinessError).message ?? 'CALL_ACTION_FAILED')
    } finally { connection.destroy() }
  }
  static startStream(): void {
    VoipBridge.stopSocket(); VoipBridge.stream?.destroy(); if (VoipBridge.retry >= 0) clearTimeout(VoipBridge.retry)
    const config = VoipBridge.configuration, run = VoipBridge.generation
    if (!config) return
    if (VoipBridge.business()) { VoipBridge.startImStream(); return }
    const token = config.accessToken
    const connection = http.createHttp(); VoipBridge.stream = connection
    const decoder = new util.TextDecoder('utf-8'); let buffer = ''
    connection.on('dataReceive', bytes => {
      if (run !== VoipBridge.generation || VoipBridge.stream !== connection) return
      buffer += decoder.decodeWithStream(new Uint8Array(bytes), { stream: true }).replace(/\r/g, '')
      if (buffer.length > 131072) { connection.destroy(); VoipBridge.reconnect(run); return }
      let index = buffer.indexOf('\n\n')
      while (index >= 0) {
        const frame = buffer.slice(0, index); buffer = buffer.slice(index + 2)
        try {
          const lines = frame.split('\n')
          const id = lines.find(line => line.startsWith('id: ')); const data = lines.find(line => line.startsWith('data: '))
          if (data) VoipBridge.adopt(JSON.parse(data.slice(6)) as CallData)
          if (id) VoipBridge.cursor = id.slice(4)
        } catch (_) { VoipBridge.emit('error', 'CALL_INVALID_EVENT') }
        index = buffer.indexOf('\n\n')
      }
    })
    connection.on('dataEnd', () => VoipBridge.reconnect(run))
    connection.requestInStream(config.apiBaseUrl + VoipBridge.prefix + '/events', {
      method: http.RequestMethod.GET, header: { 'Authorization': `Bearer ${token}`, 'X-Call-Device-Id': config.deviceId, 'Last-Event-ID': VoipBridge.cursor },
      connectTimeout: 4000, readTimeout: 60000,
    }).then(status => {
      if (VoipBridge.stream !== connection || run !== VoipBridge.generation) return
      if (status === 401 || status === 403) {
      if (token !== VoipBridge.configuration?.accessToken) { connection.destroy(); VoipBridge.reconnect(run); return }
      const event: CallEvent = { type: 'localEnded', scope: config.scope, callId: VoipBridge.current?.callId, reason: 'sessionExpired' }
      VoipBridge.reset(); VoipBridge.queue.push(event); return
    }
    if (status !== 200) { connection.destroy(); VoipBridge.reconnect(run) } }).catch(() => VoipBridge.reconnect(run))
  }
  static reconnect(run: number): void {
    if (run !== VoipBridge.generation || !VoipBridge.configuration) return
    if (VoipBridge.retry >= 0) clearTimeout(VoipBridge.retry)
    VoipBridge.retry = setTimeout(() => { VoipBridge.startStream() }, 1000)
  }
  static stopSocket(): void {
    const socket = VoipBridge.socket; VoipBridge.socket = null
    VoipBridge.imControlDeadline = 0
    if (VoipBridge.heartbeat >= 0) clearInterval(VoipBridge.heartbeat)
    VoipBridge.heartbeat = -1
    socket?.close().catch(() => {})
  }
  static startImStream(): void {
    const config = VoipBridge.configuration, run = VoipBridge.generation
    if (!config) return
    const socket = webSocket.createWebSocket(); VoipBridge.socket = socket
    const send = (op: number, body: string = '{}'): void => {
      socket.send(`{"v":1,"op":${op},"reqId":"${util.generateRandomUUID()}","ts":${Date.now()},"body":${body}}`).catch(() => {})
    }
    let receiveWindow = 10000, acknowledged = false
    let handshakeToken = config.accessToken
    VoipBridge.imControlDeadline = Date.now() + receiveWindow
    const retry = (): void => { if (VoipBridge.socket === socket && run === VoipBridge.generation) { VoipBridge.stopSocket(); VoipBridge.reconnect(run) } }
    socket.on('open', () => {
      if (VoipBridge.socket !== socket) return
      handshakeToken = config.accessToken
      send(1000, JSON.stringify({ token: handshakeToken, deviceId: config.deviceId.split('#')[0] + '#voip', platform: 'harmonyos', lastAckSeq: 0 }))
    })
    socket.on('message', (_error, text) => {
      if (run !== VoipBridge.generation || VoipBridge.socket !== socket || typeof text !== 'string') return
      VoipBridge.imControlDeadline = Date.now() + receiveWindow
      try {
        const frame = JSON.parse(text.replace(/("(?:convId|msgId|senderId|userId|peerUserId)"\s*:\s*)([0-9]{16,})(?=[,}\s])/g, '$1"$2"')) as ImFrame
        const body = frame.body
        if (frame.op === 1001) {
          acknowledged = true
          const interval = Math.max(5, Math.min(60, body.heartbeatInterval ?? 30)) * 1000
          receiveWindow = interval * 2
          VoipBridge.imControlDeadline = Date.now() + receiveWindow
          if (VoipBridge.heartbeat >= 0) clearInterval(VoipBridge.heartbeat)
          VoipBridge.heartbeat = setInterval(() => { if (Date.now() > VoipBridge.imControlDeadline) retry(); else send(2000) }, interval)
        } else if (frame.op === 1002 || frame.op === 9000) {
          if (frame.op === 1002 && handshakeToken !== VoipBridge.configuration?.accessToken) retry()
          else { VoipBridge.stopSocket(); VoipBridge.emit('error', 'CALL_CONTROL_REJECTED') }
        }
        else if (frame.op === 3002 && body.msgType === 'voip') {
          send(3003, JSON.stringify({ convId: body.convId, seq: body.seq }))
          VoipBridge.receiveInvitation(body).catch(() => VoipBridge.emit('error', 'CALL_INVITATION_FAILED'))
        } else if (frame.op === 3007) VoipBridge.receiveSignal(body)
      } catch (_) { VoipBridge.emit('error', 'CALL_INVALID_EVENT') }
    })
    socket.on('close', retry); socket.on('error', retry)
    socket.connect(config.apiBaseUrl.replace('https://', 'wss://').replace('http://', 'ws://') + '/instant-message/ws', { protocol: 'im-v1' }).catch(retry)
    setTimeout(() => { if (!acknowledged) retry() }, 10000)
  }
  private static avatarReference(value: string | undefined): string {
    const avatar = typeof value === 'string' ? value.trim() : ''
    const shortReference = /^(?:https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/|\/api\/(?:user\/avatar|f)\/)[A-Za-z0-9._~%/+-]+$/
    return avatar.length <= 256 && shortReference.test(avatar) && !/%2e|%2f|%5c|\/\.{1,2}(?:\/|$)/i.test(avatar) ? avatar : ''
  }
  private static async notificationMessage(conv: string | undefined, msg: string | undefined, callId: string = ''): Promise<CallData | null> {
    const run = VoipBridge.generation
    if (!conv || !msg || !/^[1-9][0-9]{0,18}$/.test(conv) || !/^[1-9][0-9]{0,18}$/.test(msg)) return null
    const message = await VoipBridge.request(`/api/instant-message/messages/${msg}?convId=${conv}`, '', true)
    if (run !== VoipBridge.generation || String(message.convId) !== conv || String(message.msgId) !== msg ||
        (callId && message.body?.callId !== callId)) return null
    return message
  }
  static async verifiedInvitation(message: CallData, senderAvatar: string = ''): Promise<CallData | null> {
    const config = VoipBridge.configuration, body = message.body
    const run = VoipBridge.generation
    // ★智能体主动拨号：后端 meetings/agent-call 以 senderType=BOT(2) 发 voip 邀请（真人拨号是 HUMAN(1)）。
    const senderType = message.senderType ?? 1
    if (!config || message.msgType !== 'voip' || (senderType !== 1 && senderType !== 2) || (message.msgStatus ?? 1) !== 1 ||
      !body || !body.callId || !body.roomName || !['audio', 'video'].includes(body.mediaType)) return null
    const sent = message.sendTime ?? 0, id = body.callId, now = Date.now()
    const senderId = `${message.senderId ?? ''}`, convId = `${message.convId ?? ''}`, msgId = `${message.msgId ?? ''}`
    if (!senderId || !convId || !msgId || senderId === config.userId || !Number.isSafeInteger(sent) ||
      sent <= 0 || sent > now + 5000 || sent + 60000 <= now || VoipBridge.terminal.has(id)) return null
    const detail = await VoipBridge.request(`/api/instant-message/conversations/${encodeURIComponent(convId)}`, '', true)
    if (VoipBridge.generation !== run || detail.convType !== 1 || `${detail.peerUserId ?? ''}` !== senderId ||
      sent + 60000 <= Date.now() || VoipBridge.terminal.has(id)) return null
    const callerAvatar = detail.peerAvatar?.trim() || message.senderAvatar?.trim() || VoipBridge.avatarReference(senderAvatar)
    const callerDisplayName = detail.peerName?.trim() || message.senderName?.trim() || ''
    return { protocol: 'im-voip-v1', callId: id, roomName: body.roomName, msgId, convId, version: 1, state: 'ringing', callerId: senderId, calleeId: config.userId, callerDeviceId: '', acceptedDeviceId: '', mediaType: body.mediaType, displayName: callerDisplayName, callerDisplayName, callerAvatar, expiresAt: sent + 60000, connectedAt: 0, reason: '' }
  }
  static async receiveInvitation(message: CallData, senderAvatar: string = ''): Promise<void> {
    const id = message.body?.callId
    if (!id || id === VoipBridge.pendingIncoming?.invite.callId ||
      (id === VoipBridge.current?.callId && !senderAvatar && !message.senderAvatar)) return
    const next = await VoipBridge.verifiedInvitation(message, senderAvatar)
    if (!next || next.callId === VoipBridge.pendingIncoming?.invite.callId || VoipBridge.reconcileVerifiedAvatar(next)) return
    if (VoipBridge.current || VoipBridge.pendingIncoming) {
      // receiveInvitation 里没有局部 config（verifiedInvitation 才有），只能从单例配置取。
      VoipBridge.queue.push({ type: 'busyIncoming', scope: VoipBridge.configuration?.scope ?? '', callId: next.callId,
        callerName: next.callerDisplayName ?? '', callerAvatar: next.callerAvatar ?? '', mediaType: next.mediaType })
      if (VoipBridge.queue.length > 256) { const removed = VoipBridge.queue.shift(); if (removed) VoipBridge.diagnostic('queue', 'overflow', 'none', VoipBridge.diagnosticCategory(removed.type)) }
      VoipBridge.listeners.forEach(callback => callback())
      VoipBridge.notifyBusinessEnd(next, 'busy')
      VoipBridge.rememberCallId(VoipBridge.terminal, next.callId)
      return
    }
    if (VoipBridge.background && !VoipBridge.reportedInvitations.has(next.callId)) {
      const invitation: PushInvitation = {
        callId: next.callId, convId: next.convId, msgId: next.msgId ?? '',
        calleeId: next.calleeId, mediaType: next.mediaType, expiresAt: next.expiresAt, displayName: next.displayName,
      }
      await VoipBridge.presentIncoming(invitation, util.generateRandomUUID(), next)
    } else VoipBridge.adopt(next)
  }
  static receiveSignal(event: CallData): void {
    const payload = event.payload, call = VoipBridge.current, type = event.eventType ?? ''
    if (!payload?.convId) { if (['voip:cancel', 'voip:timeout', 'voip:decline', 'voip:answered'].includes(type)) VoipBridge.diagnostic('signal', 'missing_conv', type.slice(5)); return }
    if (type === 'meeting:invite-handled') {
      const msgId = `${payload.msgId ?? ''}`
      if (msgId && `${payload.userId ?? ''}` === VoipBridge.configuration?.userId) {
        VoipBridge.markMeetingInviteHandled(msgId)
      }
      return
    }
    const terminalSignal = ['voip:cancel', 'voip:timeout', 'voip:decline'].includes(type) ||
      (type === 'voip:answered' && payload.userId === VoipBridge.configuration?.userId)
    const matches = call && payload.convId === call.convId && (payload.callId ? payload.callId === call.callId : !!payload.msgId && !!call.msgId && payload.msgId === call.msgId)
    if (matches && call) {
      if (['voip:cancel', 'voip:timeout', 'voip:decline', 'voip:answered'].includes(type)) VoipBridge.diagnostic('signal', 'matched', type.slice(5))
      if (type === 'voip:answered') {
        if (call.calleeId === VoipBridge.configuration?.userId && !call.acceptedDeviceId) VoipBridge.finish('answeredElsewhere', false)
        else if (call.callerId === VoipBridge.configuration?.userId && call.state === 'ringing') {
          const next = VoipBridge.parse(JSON.stringify(call)); next.version++; next.state = 'connecting'; next.connectExpiresAt = Date.now() + 30000; VoipBridge.adopt(next)
        }
      } else if (type === 'voip:cancel') VoipBridge.finish(call.state === 'ringing' ? 'remoteCancelled' : 'remoteEnded', false)
      else if ((call.state === 'ringing' || call.state === 'connecting') && type === 'voip:decline' && payload.reason === 'busy') {
        VoipBridge.finish('busy', false)
      } else if (call.state === 'ringing' && (type === 'voip:decline' || type === 'voip:timeout')) {
        VoipBridge.finish(type === 'voip:decline' ? 'rejected' : 'timeout', false)
      }
      return
    }
    if (['voip:cancel', 'voip:timeout', 'voip:decline', 'voip:answered'].includes(type)) VoipBridge.diagnostic('signal', 'unmatched', type.slice(5))
    if (!terminalSignal) return
    const invite = VoipBridge.pendingIncoming?.invite
    if (invite && invite.convId === payload.convId &&
      (payload.callId ? payload.callId === invite.callId : !!payload.msgId && payload.msgId === invite.msgId)) {
      VoipBridge.rememberCallId(VoipBridge.terminal, invite.callId)
      VoipBridge.dismissPendingIncoming()
    } else if (payload.callId && payload.callId !== call?.callId) VoipBridge.rememberCallId(VoipBridge.terminal, payload.callId)
  }
  static businessAction(action: string, media: string): void {
    const current = VoipBridge.current
    if (!current) return
    const next = VoipBridge.parse(JSON.stringify(current)); next.version++
    if (action === 'accept' && current.state === 'ringing') {
      next.state = 'connecting'; next.acceptedDeviceId = VoipBridge.configuration?.deviceId ?? ''; next.connectExpiresAt = Date.now() + 30000
      next.mediaType = current.mediaType === 'video' ? media : 'audio'; VoipBridge.adopt(next)
    } else if (action === 'ready' && VoipBridge.connected && VoipBridge.peerReady) { next.state = 'active'; next.connectedAt = Date.now(); VoipBridge.adopt(next) }
    else if (['end', 'cancel', 'reject', 'busy'].includes(action)) VoipBridge.finish(action === 'busy' ? 'busy' : current.state === 'ringing' ? (current.calleeId === VoipBridge.configuration?.userId ? 'rejected' : 'cancelled') : 'ended')
  }
  static async mediaJoined(): Promise<void> {
    const call = VoipBridge.current, config = VoipBridge.configuration
    const run = VoipBridge.generation
    if (!call || !config) return
    if (call.callerId === config.userId) {
      const invitation: InvitationBody = { callId: call.callId, roomName: call.roomName ?? '', mediaType: call.mediaType }
      const result = await VoipBridge.request('/api/instant-message/messages', JSON.stringify({ convId: call.convId, deviceId: config.deviceId, clientMsgId: call.callId, msgType: 'voip', body: invitation }), true, config)
      if (VoipBridge.generation !== run || VoipBridge.current?.callId !== call.callId) { call.msgId = result.msgId; VoipBridge.notifyBusinessEnd(call, 'cancel', config); return }
      const next = VoipBridge.parse(JSON.stringify(VoipBridge.current)); next.msgId = result.msgId; next.version++
      const now = Date.now(); next.expiresAt = VoipBusinessPolicy.ringDeadline(result.sendTime, now)
      if (next.state === 'ringing' && next.expiresAt <= now) { VoipBridge.current = next; VoipBridge.finish('timeout'); return }
      VoipBridge.adopt(next)
    } else {
      try {
        await VoipBridge.request('/answered', JSON.stringify({ convId: call.convId, msgId: call.msgId, callId: call.callId, roomName: call.roomName }))
      } catch (error) {
        if (run === VoipBridge.generation && VoipBridge.current?.callId === call.callId) {
          VoipBridge.emit('controlWarning', 'CALL_ANSWER_REPORT_FAILED')
        }
      }
    }
  }
  static notifyBusinessEnd(call: CallData, reason: string, captured: Configuration | null = null): void {
    const config = captured ?? VoipBridge.configuration
    if (!call.msgId || !reason || ['remoteEnded', 'remoteCancelled', 'answeredElsewhere', 'sessionChanged'].includes(reason)) return
    const caller = call.callerId === config?.userId
    const path = VoipBusinessPolicy.endAction(caller, call.state, reason)
    if (!path) return
    VoipBridge.request(path, JSON.stringify({ convId: call.convId, msgId: call.msgId, callId: call.callId, roomName: call.roomName,
      reason: caller ? (reason === 'timeout' ? 'timeout' : 'cancel') : reason === 'busy' ? 'busy' : undefined }), false, config).catch(() => {})
  }
  static adopt(value: CallData, microphoneEnabled: boolean = true): void {
    const config = VoipBridge.configuration, previous = VoipBridge.current
    if (!config || !value.callId || value.version < 1 || VoipBridge.terminal.has(value.callId) ||
      (value.callerId !== config.userId && value.calleeId !== config.userId)) return
    if (value.callerId === config.userId && value.callerDeviceId !== config.deviceId) return
    const ranks = ['ringing', 'connecting', 'active', 'ended']; const rank = ranks.indexOf(value.state)
    if (rank < 0) return
    if (previous && previous.callId === value.callId && (value.version <= previous.version || rank < ranks.indexOf(previous.state))) return
    if (previous && previous.callId !== value.callId && previous.state !== 'ended') return
    if (value.state === 'ringing' && value.expiresAt <= Date.now()) return
    if (VoipBridge.pendingIncoming && VoipBridge.pendingIncoming.invite.callId !== value.callId) VoipBridge.dismissPendingIncoming()
    if (!previous || previous.callId !== value.callId) {
      VoipBridge.microphone = microphoneEnabled
      VoipBridge.camera = value.mediaType === 'video'
      VoipBridge.mediaIssues.clear()
      VoipBridge.lastMediaEndReason = ''
      VoipBridge.cameraSwitching = false
      VoipBridge.remoteVideo = false
      VoipBridge.speakerEnabled = false
      VoipBridge.audioRoute = ''
      VoipBridge.audioRoutePending = false
      VoipBridge.audioRouteChosen = false
    }
    VoipBridge.current = value
    if (value.state !== 'ringing') VoipBridge.stopOutgoingRingtone(value.callId)
    VoipBridge.emit('snapshot', '', value)
    if (previous?.callId !== value.callId && !microphoneEnabled) VoipBridge.emit('microphone', '', undefined, '', false)
    if (value.state === 'ended') { VoipBridge.finish(); return }
    if (value.calleeId === config.userId && value.acceptedDeviceId && value.acceptedDeviceId !== config.deviceId) { VoipBridge.finish('answeredElsewhere'); return }
    if (value.state === 'ringing') {
      if (previous?.callId !== value.callId && value.calleeId === config.userId && !VoipBridge.nativeId && !VoipBridge.background) {
        VoipBridge.startIncomingRingtone(value.callId, value.expiresAt)
      }
      if (VoipBridge.business() && value.callerId === config.userId && value.callerDeviceId === config.deviceId && VoipBridge.mediaId !== value.callId) VoipBridge.startMedia(value)
      if (value.callerId === config.userId && value.callerDeviceId === config.deviceId && !VoipBridge.nativeId) VoipBridge.outgoing(value)
      if (VoipBridge.expiry >= 0) clearTimeout(VoipBridge.expiry)
      const preparing = VoipBridge.business() && value.callerId === config.userId && !value.msgId
      if (preparing) value.prepareExpiresAt = previous?.callId === value.callId ? (previous.prepareExpiresAt ?? Date.now() + 30000) : Date.now() + 30000
      const deadline = preparing ? (value.prepareExpiresAt ?? Date.now() + 30000) : value.expiresAt
      VoipBridge.expiry = setTimeout(() => { if (VoipBridge.current?.callId === value.callId && VoipBridge.current.state === 'ringing') VoipBridge.finish(preparing ? 'connectionTimeout' : 'timeout') }, Math.max(0, deadline - Date.now()))
    } else {
      VoipBridge.releaseIncomingControl(value.callId)
      VoipBridge.stopIncomingRingtone(value.callId)
      if (VoipBridge.expiry >= 0) clearTimeout(VoipBridge.expiry)
      if (value.state === 'connecting') VoipBridge.expiry = setTimeout(() => {
        if (VoipBridge.current?.callId === value.callId && VoipBridge.current.state === 'connecting') VoipBridge.finish('connectionTimeout')
      }, Math.max(0, Math.min(30000, (value.connectExpiresAt ?? (Date.now() + 30000)) - Date.now())))
      const owner = (value.callerId === config.userId && value.callerDeviceId === config.deviceId) || (value.calleeId === config.userId && value.acceptedDeviceId === config.deviceId)
      if (owner) VoipBridge.observeCellularCalls(value.callId)
      if (owner && value.state === 'connecting' && value.calleeId === config.userId) VoipBridge.reportState(voipCall.VoipCallState.VOIP_CALL_STATE_ANSWERED)
      if (owner && VoipBridge.mediaId !== value.callId) VoipBridge.startMedia(value)
    }
  }
  private static observeCellularCalls(callId: string): void {
    if (VoipBridge.cellularCallObservers.length > 0) return
    let slots = 1
    try { slots = Math.max(1, sim.getMaxSimCount()) } catch (_) {}
    for (let slotId = 0; slotId < slots; slotId++) {
      const onState = (info: observer.CallStateInfo): void => {
        const current = VoipBridge.current
        if (info.state !== call.CallState.CALL_STATE_ANSWERED || current?.callId !== callId ||
            (current.state !== 'connecting' && current.state !== 'active') ||
            !VoipBridge.cellularCallObservers.includes(onState)) return
        void VoipBridge.action('end')
      }
      try {
        observer.on('callStateChange', { slotId }, onState)
        VoipBridge.cellularCallObservers.push(onState)
      } catch (_) {}
    }
  }

  private static stopObservingCellularCalls(): void {
    const callbacks = VoipBridge.cellularCallObservers
    VoipBridge.cellularCallObservers = []
    for (const callback of callbacks) {
      try { observer.off('callStateChange', callback) } catch (_) {}
    }
  }

  static async action(action: string, mediaType: string = 'audio', systemAnswer: boolean = false): Promise<void> {
    const call = VoipBridge.current, run = VoipBridge.generation, token = VoipBridge.configuration?.accessToken; if (!call) return
    if (action === 'accept') {
      if (call.state !== 'ringing' || call.calleeId !== VoipBridge.configuration?.userId || VoipBridge.answering === call.callId || !['audio', 'video'].includes(mediaType) || (mediaType === 'video' && call.mediaType !== 'video')) return
      const nativeAnswer = VoipBridge.nativeVoiceStart != null && VoipBridge.business() &&
        (mediaType === 'audio' || (systemAnswer && (!VoipBridge.mediaForeground || !VoipBridge.mediaContentLoaded)))
      if (systemAnswer && !nativeAnswer && (!VoipBridge.mediaForeground || !VoipBridge.mediaContentLoaded)) {
        // The system answer opens the media Ability. Audio capture and routing also need its foreground window.
        if (VoipBridge.pendingSystemAnswer?.callId !== call.callId) {
          VoipBridge.pendingSystemAnswer = { callId: call.callId, mediaType }
        }
        return
      }
      VoipBridge.pendingSystemAnswer = null
      VoipBridge.answering = call.callId
      try {
        const allowed = await VoipBridge.ensurePermissions('audio')
        if (allowed && mediaType === 'video' && !nativeAnswer && run === VoipBridge.generation && VoipBridge.current?.callId === call.callId &&
          VoipBridge.current.state === 'ringing') await VoipBridge.ensurePermissions('video')
        if (run !== VoipBridge.generation || VoipBridge.current?.callId !== call.callId || VoipBridge.current.state !== 'ringing') return
        if (!allowed) {
          VoipBridge.emit('error', 'CALL_PERMISSION_REQUIRED')
          if (systemAnswer) VoipBridge.finish('permissionRequired', false)
          return
        }
        if (nativeAnswer) {
          VoipBridge.nativeVoiceCallId = call.callId
        }
      } finally { if (run === VoipBridge.generation && VoipBridge.answering === call.callId) VoipBridge.answering = '' }
    }
    if (VoipBridge.business()) { VoipBridge.businessAction(action, mediaType); return }
    if (['end', 'cancel', 'reject'].includes(action)) {
      VoipBridge.finish(call.state === 'ringing' ? (call.calleeId === VoipBridge.configuration?.userId ? 'rejected' : 'cancelled') : 'ended'); return
    }
    try {
      const next = await VoipBridge.request(`/${call.callId}/actions`, JSON.stringify({ action, actionId: util.generateRandomUUID(), answerMediaType: mediaType }))
      if (VoipBridge.current?.callId === call.callId) VoipBridge.adopt(next)
    } catch (_) { if (run !== VoipBridge.generation || token !== VoipBridge.configuration?.accessToken || VoipBridge.current?.callId !== call.callId) return; if (action !== 'ready') VoipBridge.finish('failed'); VoipBridge.emit('error', 'CALL_ACTION_FAILED') }
  }
  static resumeSystemAnswer(): void {
    const pending = VoipBridge.pendingSystemAnswer
    if (!pending || !VoipBridge.mediaForeground || !VoipBridge.mediaContentLoaded ||
      VoipBridge.current?.callId !== pending.callId) return
    VoipBridge.pendingSystemAnswer = null
    VoipBridge.action('accept', pending.mediaType, true)
  }
  static async resumeNativeMedia(): Promise<void> {
    const id = VoipBridge.nativeVoiceCallId
    const call = VoipBridge.current
    const startup = VoipBridge.nativeVoiceStartup
    // Voice calls keep one native RTC owner across window and app lifecycle changes.
    if (call?.mediaType === 'audio') return
    if (!id || !startup || (VoipBridge.nativeVoiceHandoff && VoipBridge.nativeVoiceHandoffId === id) || call?.callId !== id ||
      !VoipBridge.mediaForeground || !VoipBridge.mediaContentLoaded) return
    const handoff = VoipBridge.handoffNativeMedia(id, call, startup)
    VoipBridge.nativeVoiceHandoff = handoff
    VoipBridge.nativeVoiceHandoffId = id
    try { await handoff } finally {
      if (VoipBridge.nativeVoiceHandoff === handoff) {
        VoipBridge.nativeVoiceHandoff = null
        VoipBridge.nativeVoiceHandoffId = ''
      }
    }
  }
  private static async handoffNativeMedia(id: string, call: CallData, startup: Promise<void>): Promise<void> {
    try { await startup } catch (_) { return }
    if (VoipBridge.nativeVoiceCallId !== id || VoipBridge.current?.callId !== id || !VoipBridge.mediaForeground) return
    if (call.mediaType === 'video' && !await VoipBridge.ensurePermissions('video')) {
      VoipBridge.camera = false
      VoipBridge.emit('camera', '', undefined, '', false)
    }
    if (VoipBridge.nativeVoiceCallId !== id || VoipBridge.current?.callId !== id || !VoipBridge.mediaForeground) return
    VoipBridge.nativeVoiceCallId = ''
    VoipBridge.nativeVoiceStartup = null
    try { await VoipBridge.nativeVoiceStop?.() } catch (error) {
      if (VoipBridge.current?.callId === id) {
        VoipBridge.finish('mediaFailed')
      }
      return
    }
    if (VoipBridge.current?.callId === id) {
      if (!VoipBridge.mediaForeground) VoipBridge.nativeVoiceCallId = id
      VoipBridge.nativeHandoffCallId = id
      VoipBridge.startMedia(call)
    }
  }
  static async ensurePermissions(mediaType: string): Promise<boolean> {
    const context = VoipBridge.mediaForeground ? (VoipBridge.mediaContext ?? VoipBridge.context) : VoipBridge.context
    if (!context) return false
    const permissions: Permissions[] = ['ohos.permission.MICROPHONE']
    if (mediaType === 'video') permissions.push('ohos.permission.CAMERA')
    try {
      const manager = abilityAccessCtrl.createAtManager()
      const token = context.applicationInfo.accessTokenId
      const missing = permissions.filter(permission => manager.checkAccessTokenSync(token, permission) !== 0)
      if (!missing.length) return true
      const result = await manager.requestPermissionsFromUser(context, missing)
      const allowed = result.authResults.length === missing.length && result.authResults.every(value => value === 0)
      return allowed
    } catch (error) {
      return false
    }
  }
  static async setCamera(enabled: boolean): Promise<void> {
    const call = VoipBridge.current, run = VoipBridge.generation
    if (!call || call.mediaType !== 'video') return
    const allowed = !enabled || await VoipBridge.ensurePermissions('video')
    if (run !== VoipBridge.generation || VoipBridge.current?.callId !== call.callId) return
    if (!allowed) { VoipBridge.emit('error', 'CALL_PERMISSION_REQUIRED'); return }
    VoipBridge.camera = enabled
    VoipBridge.media(JSON.stringify({ op: 'camera', callId: call.callId, enabled }))
    VoipBridge.emit('camera', '', undefined, '', enabled)
  }
  private static switchCamera(): void {
    const call = VoipBridge.current
    if (!call || call.mediaType !== 'video' || !VoipBridge.camera || VoipBridge.cameraSwitching ||
      !VoipBridge.mediaForeground || !VoipBridge.mediaReady) return
    VoipBridge.cameraSwitching = true
    VoipBridge.emit('cameraSwitching', '', undefined, '', true)
    VoipBridge.media(JSON.stringify({ op: 'switchCamera', callId: call.callId }))
  }
  static startMedia(call: CallData): void {
    const run = VoipBridge.generation
    VoipBridge.connect(call).catch(() => {
      if (run !== VoipBridge.generation || VoipBridge.current?.callId !== call.callId) return
      VoipBridge.finish('mediaFailed')
    })
  }
  static async connect(call: CallData): Promise<void> {
    const handoff = VoipBridge.nativeHandoffCallId === call.callId
    VoipBridge.nativeHandoffCallId = ''
    VoipBridge.mediaId = call.callId
    if (!handoff) { VoipBridge.connected = false; VoipBridge.peerReady = false; VoipBridge.readySent = false }
    if (call.mediaType !== 'video') VoipBridge.camera = false
    const run = VoipBridge.generation
    const credentials = VoipBridge.business() ? await VoipBridge.request(`/api/instant-message/meetings/rtc/rooms/${encodeURIComponent(call.roomName ?? '')}/tokens`, JSON.stringify({ platform: 'harmonyos', deviceId: VoipBridge.configuration?.deviceId, displayName: VoipBridge.configuration?.userId }), true) : await VoipBridge.request(`/${call.callId}/credentials`, '{}')
    if (VoipBridge.business()) { credentials.serverUrl = credentials.wsUrl; credentials.participantToken = credentials.token }
    if (run !== VoipBridge.generation || VoipBridge.current?.callId !== call.callId || VoipBridge.terminal.has(call.callId)) return
    const signal = credentials.serverUrl ?? ''
    if (!signal.startsWith('wss://') && !(VoipBridge.configuration?.development && signal.startsWith('ws://'))) throw new Error('CALL_INSECURE_MEDIA_URL')
    if (call.mediaType === 'audio' && VoipBridge.business() && VoipBridge.nativeVoiceStart != null) {
      VoipBridge.nativeVoiceCallId = call.callId
    }
    VoipBridge.speaker(VoipBridge.current?.mediaType === 'video', false)
    if (VoipBridge.nativeVoiceCallId === call.callId) {
      const context = VoipBridge.context, start = VoipBridge.nativeVoiceStart
      const token = credentials.participantToken
      if (!context || !start || !token) throw new Error('CALL_NATIVE_AUDIO_UNAVAILABLE')
      const startup = start(context, call.callId, signal, token)
      VoipBridge.nativeVoiceStartup = startup
      await startup
      if (call.mediaType !== 'audio' && VoipBridge.mediaForeground && VoipBridge.mediaContentLoaded) VoipBridge.resumeNativeMedia()
      return
    }
    const peerId = call.callerId === VoipBridge.configuration?.userId ? call.calleeId : call.callerId
    VoipBridge.media(JSON.stringify({ op: 'connect', protocol: call.protocol, callId: call.callId, peerId, serverUrl: credentials.serverUrl, participantToken: credentials.participantToken, mediaType: call.mediaType, microphoneEnabled: VoipBridge.microphone, cameraEnabled: VoipBridge.camera }))
    if (!VoipBridge.mediaForeground) VoipBridge.showMedia()
  }
  // 只结束通话窗口。进行中和重连中的通话都持有 current，系统来电核验期间还可能只有 pendingIncoming。
  static closeEndedMedia(): void {
    const context = VoipBridge.mediaContext
    if (!context || VoipBridge.current || VoipBridge.pendingIncoming || VoipBridge.closingMediaContext === context) return
    VoipBridge.closingMediaContext = context
    context.terminateSelf().catch(() => {
      if (VoipBridge.closingMediaContext === context) VoipBridge.closingMediaContext = null
      VoipBridge.diagnostic('presentation', 'failed')
    })
  }
  static showMedia(): void {
    const call = VoipBridge.current, context = VoipBridge.context
    if (!call || !context) return
    VoipBridge.diagnostic('presentation', 'requested')
    const bundleName = context.abilityInfo.bundleName
    const moduleName = context.abilityInfo.moduleName
    context.startAbility({ bundleName, moduleName, abilityName: 'NuwaxVoipMediaAbility' }).catch(() => {
      if (VoipBridge.current?.callId !== call.callId) return
      VoipBridge.diagnostic('presentation', 'failed')
      VoipBridge.emit('error', 'CALL_MEDIA_HOST_FAILED')
    })
  }
  static media(raw: string): void {
    if (VoipBridge.nativeVoiceCallId) {
      const command = JSON.parse(raw) as Command
      if (command.op === 'microphone') VoipBridge.nativeVoiceMute?.(command.enabled !== true)
      if (command.op === 'disconnect') {
        VoipBridge.nativeVoiceCallId = ''
        VoipBridge.nativeVoiceStartup = null
        const stop = VoipBridge.nativeVoiceStop
        if (stop) stop().catch(() => {})
      }
      return
    }
    if (!VoipBridge.controller || !VoipBridge.mediaReady) { VoipBridge.commands.push(raw); if (VoipBridge.commands.length > 16) VoipBridge.commands.shift(); return }
    VoipBridge.controller.runJavaScript(`window.nuwaxVoipMedia.execute(${JSON.stringify(raw)})`).catch(() => {
      const command = JSON.parse(raw) as Command
      if (command.callId && command.callId !== VoipBridge.current?.callId) return
      if (command.op === 'switchCamera') {
        VoipBridge.cameraSwitching = false
        VoipBridge.emit('cameraSwitching', '', undefined, '', false)
      }
      VoipBridge.emit('error', 'CALL_MEDIA_COMMAND_FAILED')
    })
  }
  private static setMicrophone(enabled: boolean): void {
    const callId = VoipBridge.current?.callId
    if (!callId) return
    VoipBridge.microphone = enabled
    VoipBridge.media(JSON.stringify({ op: 'microphone', callId, enabled }))
    VoipBridge.emit('microphone', '', undefined, '', enabled)
  }
  private static reportMicrophone(): void {
    if (!VoipBridge.nativeId) return
    const event = VoipBridge.microphone ? voipCall.CallAudioEvent.AUDIO_EVENT_UNMUTED : voipCall.CallAudioEvent.AUDIO_EVENT_MUTED
    voipCall.reportCallAudioEventChange(VoipBridge.nativeId, event).catch(() => {})
  }
  static mediaEvent(raw: string): void {
    try {
      const event = JSON.parse(raw) as MediaEvent
      if (event.type === 'disconnected' && event.released === true) {
        return
      }
      if (event.type === 'webReady') {
        VoipBridge.mediaReady = true
        const pending = VoipBridge.commands
        VoipBridge.commands = []
        // 队列只供网页使用。原生启动时已读取最新开麦状态，不能让迟到的网页重放旧操作。
        if (!VoipBridge.nativeVoiceCallId) pending.forEach(command => VoipBridge.media(command))
        return
      }
      const call = VoipBridge.current
      if (!call || event.callId !== call.callId) return
      if (event.type === 'peerParticipantConnected' && VoipBridge.business() &&
        call.callerId === VoipBridge.configuration?.userId && call.state === 'ringing') {
        // Stop ringback when the peer joins, while keeping the connection deadline until ready.
        const next = VoipBridge.parse(JSON.stringify(call)); next.version++; next.state = 'connecting'
        next.connectExpiresAt = Date.now() + 30000
        VoipBridge.adopt(next)
      }
      if (event.type === 'connected') {
        const firstConnection = !VoipBridge.connected
        VoipBridge.connected = true; VoipBridge.reconnecting = false
        if (firstConnection) VoipBridge.speaker(call.mediaType === 'video', false)
        else VoipBridge.refreshAudioRoute()
        if (VoipBridge.nativeVoiceCallId !== call.callId) VoipBridge.startTask()
        const id = call.callId, run = VoipBridge.generation
        if (firstConnection && VoipBridge.business()) VoipBridge.mediaJoined().catch(() => {
          if (run === VoipBridge.generation && VoipBridge.current?.callId === id) {
            VoipBridge.finish('mediaFailed')
          }
        })
        VoipBridge.syncOutgoingRingtone()
      }
      if (event.type === 'reconnecting') VoipBridge.reconnecting = true
      if (event.type === 'peerMediaReady') VoipBridge.peerReady = true
      if (event.type === 'microphone') {
        VoipBridge.microphone = event.enabled === true
        VoipBridge.reportMicrophone()
      }
      if (event.type === 'camera') VoipBridge.camera = event.enabled === true
      if (event.type === 'remoteVideo') VoipBridge.remoteVideo = event.enabled === true
      if (event.type === 'cameraSwitching') VoipBridge.cameraSwitching = event.enabled === true
      if (event.type === 'remoteEnded') { VoipBridge.finish('remoteEnded', false); return }
      if (event.type === 'disconnected') { VoipBridge.finish(call.state === 'active' ? 'disconnected' : 'mediaFailed'); return }
      if (event.type === 'error' && event.fatal !== false) { VoipBridge.finish('mediaFailed'); return }
      if (['localMicIssue', 'localCameraIssue', 'peerMicIssue', 'peerCameraIssue'].includes(event.type)) {
        const code = event.code ?? ''
        if (['missing', 'denied', 'unreadable', 'failed'].includes(code)) VoipBridge.mediaIssues.set(event.type, code)
        else VoipBridge.mediaIssues.delete(event.type)
        VoipBridge.emit(event.type, VoipBridge.mediaIssues.get(event.type) ?? '')
      } else VoipBridge.emit(event.type, event.code, undefined, '', event.enabled)
      if (VoipBridge.current?.callId === call.callId && VoipBridge.connected && VoipBridge.peerReady && !VoipBridge.readySent) {
        VoipBridge.readySent = true
        if (VoipBridge.current?.mediaType === 'audio') {
          try {
            vibrator.startVibration({ type: 'time', duration: 60 }, CONNECTED_VIBRATION_ATTRIBUTE).catch(() => {})
          } catch (_) {}
        }
        VoipBridge.reportState(voipCall.VoipCallState.VOIP_CALL_STATE_ACTIVE, VoipBridge.nativeId, call.mediaType)
        VoipBridge.action('ready')
      }
    } catch (_) { VoipBridge.emit('error', 'CALL_INVALID_MEDIA_EVENT') }
  }
  static async outgoing(call: CallData): Promise<void> {
    const id = util.generateRandomUUID(), run = VoipBridge.generation
    VoipBridge.nativeId = id
    // 系统横幅头像＝被叫方头像：受保护地址（/api/f/）必须带 Bearer 拉取，拿不到再退回 1×1 纯色占位
    // （只给占位图时系统只会画被叫名首字圆，见真机截图）。主叫上报要快，头像预算压到 1s。
    const avatar = await VoipBridge.loadCallAvatar(call.calleeAvatar ?? '', 96, 1000).catch((): image.PixelMap | null => null)
    const picture = avatar ?? await image.createPixelMap(new Uint8Array([61, 89, 139, 255]).buffer, { size: { width: 1, height: 1 }, pixelFormat: image.PixelMapFormat.RGBA_8888 })
    try {
      if (run !== VoipBridge.generation || VoipBridge.current?.callId !== call.callId) return
      const result = await voipCall.reportOutgoingCall({ callId: id, voipCallType: call.mediaType === 'video' ? voipCall.VoipCallType.VOIP_CALL_VIDEO : voipCall.VoipCallType.VOIP_CALL_VOICE,
        userName: call.calleeDisplayName ?? call.calleeId, userProfile: picture, abilityName: 'NuwaxVoipMediaAbility',
        voipCallState: voipCall.VoipCallState.VOIP_CALL_STATE_DIALING, isConferenceCall: false })
      if (run !== VoipBridge.generation || VoipBridge.current?.callId !== call.callId) {
        await voipCall.reportCallStateChange(id, voipCall.VoipCallState.VOIP_CALL_STATE_DISCONNECTED); return
      }
      if (result !== voipCall.ErrorReason.ERROR_NONE) VoipBridge.finish('systemFailed')
    } catch (error) {
      if (run === VoipBridge.generation && VoipBridge.current?.callId === call.callId) {
        VoipBridge.finish('systemFailed')
      }
    }
    finally { picture.release() }
  }
  static pushDelivery(info: pushCommon.VoIPInfo): PushDelivery | null {
    // Push Kit documents both a typed callId and a VoIP envelope inside PushPayload.data.
    let envelope: PushDelivery | null = null
    try { envelope = JSON.parse(info.data) as PushDelivery } catch (_) {}
    if (envelope && typeof envelope.data === 'string' &&
      typeof envelope.callId === 'string' && envelope.callId) {
      if (!info.callId || info.callId === envelope.callId) return envelope
      return { callId: info.callId, data: '' }
    }
    if (info.callId) return { callId: info.callId, data: info.data }
    return null
  }
  static pushInvitation(raw: string): PushInvitation | null {
    let invite: PushInvitation
    try { invite = JSON.parse(raw) as PushInvitation } catch (_) { return null }
    const userId = VoipBridge.configuration?.userId, now = Date.now()
    if (!invite || !userId || invite.calleeId !== userId || typeof invite.callId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(invite.callId) || !['audio', 'video'].includes(invite.mediaType) ||
      !Number.isSafeInteger(invite.expiresAt) || invite.expiresAt <= now || VoipBridge.terminal.has(invite.callId)) return null
    // Event invites (no message) are only ever meeting rings and validate from the payload.
    const signal = invite.scene === 'meeting' && invite.inviteSource === 'signal'
    if (VoipBridge.business() && (invite.type !== 'voip' || (invite.scene !== undefined && !['call', 'meeting'].includes(invite.scene)) ||
      invite.expiresAt > now + 65000 ||
      (!signal && (typeof invite.convId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(invite.convId) ||
        typeof invite.msgId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(invite.msgId))))) return null
    const pushEnvironment = VoipBridge.configuration?.pushBusinessEnvironment
    if (invite.pushEnvironment && pushEnvironment && invite.pushEnvironment !== pushEnvironment) return null
    if (invite.scene === 'meeting' && (!VoipBridge.supportsMeetingPush() ||
      typeof invite.inviteId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(invite.inviteId) ||
      (signal && (typeof invite.roomName !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(invite.roomName))) ||
      (!signal && VoipBridge.handledMeetingMessages.has(invite.msgId)))) return null
    return invite
  }
  private static resolveMeetingMessage(invite: PushInvitation, message: CallData): ResolvedIncoming | null {
    const body = message.body, now = Date.now(), sent = message.sendTime ?? 0
    const sender = `${message.senderId ?? ''}`
    if (!body || message.msgType !== 'meeting_invite' || (message.msgStatus ?? 1) !== 1 ||
      (message.senderType ?? 1) !== 1 || !sender || sender === invite.calleeId || body.silent === true ||
      body.inviteId !== invite.inviteId || body.mediaType !== invite.mediaType ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(body.roomName ?? '') ||
      !Number.isSafeInteger(sent) || sent <= 0 || sent > now + 5000 || sent + 60000 <= now ||
      invite.expiresAt > sent + 60000) return null
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const passcode = body.passcode ?? ''
    if (!title || (passcode && !/^[0-9]{4,6}$/.test(passcode))) return null
    const meeting: MeetingInvitation = { inviteId: invite.inviteId ?? '', convId: invite.convId, msgId: invite.msgId,
      roomName: body.roomName, title, passcode }
    return { meeting, callerAvatar: message.senderAvatar?.trim() || VoipBridge.avatarReference(invite.senderAvatar),
      callerName: message.senderName?.trim() }
  }
  static async resolvePushInvitation(pending: PendingIncoming): Promise<ResolvedIncoming | null> {
    const invite = pending.invite
    if (!VoipBridge.business()) {
      const call = await VoipBridge.request(`/${encodeURIComponent(invite.callId)}`)
      return call.callId === invite.callId && call.calleeId === invite.calleeId ? { call, callerAvatar: call.callerAvatar } : null
    }
    if (invite.scene === 'meeting') {
      // Event invites have no message: the invitation is the push payload itself.
      if (invite.inviteSource === 'signal') {
        const title = (invite.title ?? '').trim(), passcode = invite.passcode ?? ''
        if (!title || (passcode && !/^[0-9]{4,6}$/.test(passcode)) ||
          invite.expiresAt <= Date.now() || VoipBridge.terminal.has(invite.callId)) return null
        const meeting: MeetingInvitation = {
          inviteId: invite.inviteId ?? '', convId: '', msgId: '', roomName: invite.roomName ?? '', title, passcode,
        }
        return { meeting, callerAvatar: VoipBridge.avatarReference(invite.senderAvatar), callerName: invite.displayName?.trim() }
      }
      const msg = await VoipBridge.notificationMessage(invite.convId, invite.msgId, '')
      if (VoipBridge.pendingIncoming !== pending || !msg) return null
      return VoipBridge.resolveMeetingMessage(invite, msg)
    }
    const msg = await VoipBridge.notificationMessage(invite.convId, invite.msgId, invite.callId)
    if (VoipBridge.pendingIncoming !== pending || !msg) return null
    if (msg.body?.mediaType !== invite.mediaType) return null
    const call = await VoipBridge.verifiedInvitation(msg, invite.senderAvatar ?? '')
    if (!call || invite.expiresAt > call.expiresAt) return null
    call.expiresAt = invite.expiresAt
    return { call, callerAvatar: call.callerAvatar }
  }
  static avatarAddress(raw: string, baseUrl: string): string {
    const avatar = raw.trim()
    const address = avatar.startsWith('/') && VoipBridge.avatarReference(avatar) ? baseUrl.replace(/\/$/, '') + avatar : avatar
    if (/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/[^\s\\]+$/.test(address)) return address
    // 开发/联调环境的服务端是 http：只放行与配置同源的头像，避免把 Bearer 发给第三方。
    const base = baseUrl.replace(/\/$/, '')
    if (VoipBridge.configuration?.development === true && base.length > 0 && address.startsWith(base + '/') &&
      !/[\s\\]/.test(address)) return address
    return ''
  }
  /**
   * 通话页头像：受保护地址（/api/f/、/api/user/avatar/）必须带 Bearer 拉取再解码成 PixelMap。
   * ★ArkUI <image> 直连这些地址不带 Cookie，服务端回 200 + JSON 错误包，Image 解码失败后永远
   *   只剩首字圆（鸿蒙拨打页实测）。与 Android VoipNativeCallView.loadPeerAvatar 同规则：只对
   *   同源受保护路径带 token，跨域地址一律不带，避免把登录凭据发给第三方。
   */
  static async loadCallAvatar(reference: string, size: number = 208, timeout: number = 4000): Promise<image.PixelMap | null> {
    const config = VoipBridge.configuration
    const address = VoipBridge.avatarAddress(reference, config?.apiBaseUrl ?? '')
    if (!config || !address) return null
    const base = config.apiBaseUrl.replace(/\/$/, '')
    const protectedPath = address.startsWith(base + '/api/f/') || address.startsWith(base + '/api/user/avatar/')
    const connection = http.createHttp()
    try {
      const header: Record<string, string> = {}
      if (protectedPath) header['Authorization'] = `Bearer ${config.accessToken}`
      const response = await connection.request(address, {
        method: http.RequestMethod.GET, header, expectDataType: http.HttpDataType.ARRAY_BUFFER,
        connectTimeout: timeout, readTimeout: timeout, maxLimit: 4 * 1024 * 1024, usingCache: false,
      })
      if (response.responseCode !== 200 || !(response.result instanceof ArrayBuffer)) return null
      const source = image.createImageSource(response.result)
      try {
        const info = await source.getImageInfo()
        const width = info.size.width, height = info.size.height
        if (width < 1 || height < 1 || width * height > 4096 * 4096) return null
        const scale = Math.min(1, size / Math.max(width, height))
        return await source.createPixelMap({ desiredSize: { width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)) }, desiredPixelFormat: image.PixelMapFormat.RGBA_8888 })
      } finally { await source.release().catch(() => {}) }
    } catch (_) {
      return null
    } finally { connection.destroy() }
  }
  private static backfillCallerAvatar(call: CallData, avatar: string): void {
    const config = VoipBridge.configuration
    if (!config || call.protocol !== 'im-voip-v1' || call.calleeId !== config.userId || call.state === 'ended' ||
      VoipBridge.avatarAddress(call.callerAvatar ?? '', config.apiBaseUrl) || !VoipBridge.avatarAddress(avatar, config.apiBaseUrl)) return
    call.callerAvatar = avatar
    call.version++
    VoipBridge.emit('snapshot', '', call)
  }
  private static reconcileVerifiedAvatar(invitation: CallData): boolean {
    const call = VoipBridge.current
    if (invitation.protocol !== 'im-voip-v1' || call?.callId !== invitation.callId) return false
    if (call.convId === invitation.convId && call.msgId === invitation.msgId && call.callerId === invitation.callerId &&
      call.calleeId === invitation.calleeId) VoipBridge.backfillCallerAvatar(call, invitation.callerAvatar ?? '')
    return true
  }
  private static loadIncomingAvatar(avatar: string): Promise<image.PixelMap | null> {
    const address = VoipBridge.avatarAddress(avatar, VoipBridge.configuration?.apiBaseUrl ?? '')
    if (!address) return Promise.resolve(null)
    return new Promise<image.PixelMap | null>(resolve => {
      const connection = http.createHttp()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; resolve(null); connection.destroy() }, 750)
      // The system avatar is requested without session credentials, including across redirects.
      connection.request(address, {
        method: http.RequestMethod.GET, expectDataType: http.HttpDataType.ARRAY_BUFFER,
        connectTimeout: 750, readTimeout: 750, maxLimit: 1024 * 1024, usingCache: false,
      }).then(async response => {
        if (timedOut || response.responseCode !== 200 || !(response.result instanceof ArrayBuffer)) return null
        const source = image.createImageSource(response.result)
        try {
          const info = await source.getImageInfo()
          const width = info.size.width, height = info.size.height
          if (timedOut || width < 1 || height < 1 || width * height > 4096 * 4096) return null
          const scale = Math.min(1, 96 / Math.max(width, height))
          return await source.createPixelMap({ desiredSize: { width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale)) }, desiredPixelFormat: image.PixelMapFormat.RGBA_8888 })
        } finally { await source.release().catch(() => {}) }
      }).then(picture => {
        if (timedOut) { picture?.release().catch(() => {}); return }
        resolve(picture)
      }).catch(() => resolve(null)).finally(() => {
        clearTimeout(timer)
        if (!timedOut) connection.destroy()
      })
    })
  }
  private static incomingIdentity(verification: Promise<ResolvedIncoming | null>, pending: PendingIncoming): Promise<IncomingIdentity> {
    const identity: IncomingIdentity = { callerName: '', picture: null, invalid: false }
    const budget = Math.min(1800, pending.invite.expiresAt - Date.now() - 250)
    if (budget <= 0) return Promise.resolve(identity)
    // Keep the Huawei reporting deadline independent of the profile or IM server response.
    return new Promise<IncomingIdentity>(resolve => {
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; resolve(identity) }, budget)
      verification.then(resolved => {
        if (timedOut || VoipBridge.pendingIncoming !== pending) return null
        if (!resolved) { identity.invalid = true; return null }
        identity.callerName = resolved.callerName || resolved.call?.displayName || ''
        return VoipBridge.loadIncomingAvatar(resolved.callerAvatar ?? '')
      }).catch((): image.PixelMap | null => null).then(picture => {
        clearTimeout(timer)
        if (timedOut || VoipBridge.pendingIncoming !== pending) {
          picture?.release().catch(() => {})
        } else identity.picture = picture
        resolve(identity)
      })
    })
  }
  private static async startIncomingRingtone(callId: string, expiresAt: number): Promise<void> {
    const context = VoipBridge.context
    if (!context || VoipBridge.incomingRingtone) return
    const ringtone: IncomingRingtone = { callId }
    const source = 'voip/ringtone.m4a'
    VoipBridge.incomingRingtone = ringtone
    const fail = (error: BusinessError): void => {
      if (VoipBridge.incomingRingtone !== ringtone) return
      VoipBridge.stopIncomingRingtone(callId)
    }
    try {
      await VoipBridge.ringtoneRelease
      if (VoipBridge.incomingRingtone !== ringtone) return
      const volume = await audio.getAudioManager().getVolumeManager().getVolumeGroupManager(audio.DEFAULT_VOLUME_GROUP_ID)
      if (VoipBridge.incomingRingtone !== ringtone) return
      const ringerMode = volume.getRingerModeSync()
      if (ringerMode === audio.AudioRingMode.RINGER_MODE_VIBRATE) {
        // 震动模式下系统不会播放铃声；由端上循环驱动震动，否则来电/会议邀请只剩视觉提示。
        VoipBridge.startIncomingVibration(ringtone)
        return
      }
      if (ringerMode !== audio.AudioRingMode.RINGER_MODE_NORMAL) {
        VoipBridge.stopIncomingRingtone(callId)
        return
      }
      const player = await media.createAVPlayer()
      if (VoipBridge.incomingRingtone !== ringtone) {
        await player.release()
        return
      }
      ringtone.player = player
      player.on('error', fail)
      player.on('stateChange', state => {
        if (VoipBridge.incomingRingtone !== ringtone) return
        try {
          if (state === 'initialized') {
            player.audioRendererInfo = { usage: audio.StreamUsage.STREAM_USAGE_RINGTONE, rendererFlags: 0 }
            player.prepare().catch(fail)
          } else if (state === 'prepared') {
            if (expiresAt <= Date.now()) {
              VoipBridge.stopIncomingRingtone(callId)
              return
            }
            player.loop = true
            player.play().catch(fail)
          }
        } catch (error) { fail(error as BusinessError) }
      })
      const descriptor = context.resourceManager.getRawFdSync(source)
      ringtone.closeSource = () => context.resourceManager.closeRawFdSync(source)
      player.fdSrc = descriptor
    } catch (error) { fail(error as BusinessError) }
  }
  static syncOutgoingRingtone(): void {
    const call = VoipBridge.current, route = VoipBridge.audioRoute
    const defaultRoute = call?.mediaType === 'video' ? 'speaker' : 'earpiece'
    let speakerOnly = false
    if (call?.mediaType === 'audio' && route === 'speaker') {
      try {
        const devices = audio.getAudioManager().getRoutingManager().getDevicesSync(audio.DeviceFlag.OUTPUT_DEVICES_FLAG)
        speakerOnly = devices.length > 0 && !devices.some(device => device.deviceType === audio.DeviceType.EARPIECE)
      } catch (_) {}
    }
    const routeReady = route.length > 0 && !VoipBridge.audioRoutePending &&
      (VoipBridge.audioRouteChosen || route === defaultRoute || speakerOnly || (route !== 'speaker' && route !== 'earpiece'))
    if (call && call.state === 'ringing' && call.callerId === VoipBridge.configuration?.userId &&
      call.expiresAt > Date.now() && VoipBridge.connected && routeReady) {
      VoipBridge.startOutgoingRingtone(call.callId)
    } else VoipBridge.stopOutgoingRingtone()
  }
  private static async startOutgoingRingtone(id: string): Promise<void> {
    const call = VoipBridge.current, context = VoipBridge.context
    if (!context || !call || call.callId !== id || call.state !== 'ringing' ||
      call.callerId !== VoipBridge.configuration?.userId || !VoipBridge.connected) return
    if (VoipBridge.outgoingRingtone?.callId === id) return
    VoipBridge.stopOutgoingRingtone()
    const ringtone: OutgoingRingtone = { callId: id, timer: -1 }
    VoipBridge.outgoingRingtone = ringtone
    const source = 'voip/ringtone.m4a'
    const fail = (error: BusinessError): void => {
      if (VoipBridge.outgoingRingtone !== ringtone) return
      console.warn(`[NuwaxVoip] outgoing ringtone failed: ${error.code}`)
      VoipBridge.stopOutgoingRingtone(id)
    }
    ringtone.timer = setTimeout(() => VoipBridge.stopOutgoingRingtone(id), 95000)
    try {
      await VoipBridge.outgoingRingtoneRelease
      if (VoipBridge.outgoingRingtone !== ringtone) return
      const player = await media.createAVPlayer()
      if (VoipBridge.outgoingRingtone !== ringtone) { await player.release(); return }
      ringtone.player = player
      player.on('error', fail)
      player.on('stateChange', state => {
        if (VoipBridge.outgoingRingtone !== ringtone) return
        if (VoipBridge.current?.callId !== id || VoipBridge.current.state !== 'ringing') {
          VoipBridge.stopOutgoingRingtone(id); return
        }
        try {
          if (state === 'initialized') {
            player.audioRendererInfo = { usage: call.mediaType === 'video' ?
              audio.StreamUsage.STREAM_USAGE_VIDEO_COMMUNICATION : audio.StreamUsage.STREAM_USAGE_VOICE_COMMUNICATION, rendererFlags: 0 }
            player.prepare().catch(fail)
          } else if (state === 'prepared') {
            if (call.expiresAt <= Date.now()) { VoipBridge.stopOutgoingRingtone(id); return }
            player.loop = true
            player.play().catch(fail)
          }
        } catch (error) { fail(error as BusinessError) }
      })
      const descriptor = context.resourceManager.getRawFdSync(source)
      ringtone.closeSource = () => context.resourceManager.closeRawFdSync(source)
      player.fdSrc = descriptor
    } catch (error) { fail(error as BusinessError) }
  }
  private static stopOutgoingRingtone(id: string = ''): void {
    const ringtone = VoipBridge.outgoingRingtone
    if (!ringtone || (id.length > 0 && ringtone.callId !== id)) return
    VoipBridge.outgoingRingtone = null
    if (ringtone.timer >= 0) clearTimeout(ringtone.timer)
    const player = ringtone.player
    if (!player) { ringtone.closeSource?.(); return }
    VoipBridge.outgoingRingtoneRelease = Promise.resolve().then(() => player.release()).finally(() => {
      ringtone.closeSource?.()
    }).catch(() => {})
  }
  /**
   * 震动模式下由端上循环驱动震动（与 Android 前台服务的波形一致：约 250ms 震、1000ms 停）。
   * 系统手机 App 自己振铃，这里不依赖通知渠道，因此不会出现「只震一次」。
   */
  private static startIncomingVibration(ringtone: IncomingRingtone): void {
    if (ringtone.vibrationTimer !== undefined) return
    const pulse = (): void => {
      if (VoipBridge.incomingRingtone !== ringtone) return
      try {
        vibrator.startVibration({ type: 'time', duration: 250 }, INCOMING_VIBRATION_ATTRIBUTE).catch(() => {})
      } catch (_) {}
    }
    pulse()
    ringtone.vibrationTimer = setInterval(pulse, 1250)
  }
  private static stopIncomingVibration(ringtone: IncomingRingtone): void {
    if (ringtone.vibrationTimer === undefined) return
    clearInterval(ringtone.vibrationTimer)
    ringtone.vibrationTimer = undefined
    try { vibrator.stopVibrationSync() } catch (_) {}
  }
  private static stopIncomingRingtone(callId?: string): void {
    const ringtone = VoipBridge.incomingRingtone
    if (!ringtone || (callId !== undefined && ringtone.callId !== callId)) return
    VoipBridge.incomingRingtone = null
    VoipBridge.stopIncomingVibration(ringtone)
    const player = ringtone.player
    if (!player) return
    VoipBridge.ringtoneRelease = Promise.resolve().then(() => player.release())
      .finally(() => ringtone.closeSource?.()).catch(() => {})
  }
  static clearPendingIncoming(): void {
    const pending = VoipBridge.pendingIncoming
    if (pending) {
      clearTimeout(pending.timer)
      if (pending.meetingStatusTimer !== undefined) clearTimeout(pending.meetingStatusTimer)
    }
    VoipBridge.pendingIncoming = null
  }
  static dismissPendingIncoming(): void {
    const pending = VoipBridge.pendingIncoming
    if (pending) VoipBridge.releaseIncomingControl(pending.invite.callId)
    if (pending && VoipBridge.nativeId === pending.nativeId) {
      VoipBridge.reportState(voipCall.VoipCallState.VOIP_CALL_STATE_DISCONNECTED)
      VoipBridge.nativeId = ''
    }
    VoipBridge.clearPendingIncoming()
  }
  private static markMeetingInviteHandled(msgId: string): void {
    // Event invites have no message id; remembering '' would block every later invitation.
    if (msgId) VoipBridge.rememberCallId(VoipBridge.handledMeetingMessages, msgId)
    const pending = VoipBridge.pendingIncoming
    if (pending?.invite.scene === 'meeting' && msgId && pending.invite.msgId === msgId) VoipBridge.dismissPendingIncoming()
    VoipBridge.queue = VoipBridge.queue.filter(item => item.type !== 'meetingInvite' || !msgId || item.msgId !== msgId)
  }
  /** 业务页已经进入同一房间时，立即关闭系统会议来电及其铃声。 */
  private static dismissMeetingInvite(roomName: string): void {
    if (!roomName) return
    const pending = VoipBridge.pendingIncoming
    if (pending?.invite.scene === 'meeting' && pending.meeting?.roomName === roomName) {
      VoipBridge.markMeetingInviteHandled(pending.meeting.msgId)
      if (VoipBridge.pendingIncoming === pending) VoipBridge.dismissPendingIncoming()
    }
    VoipBridge.queue = VoipBridge.queue.filter(item => item.type !== 'meetingInvite' || item.roomName !== roomName)
  }
  private static reportMeetingInvitation(pending: PendingIncoming, action: string): void {
    const meeting = pending.meeting, config = VoipBridge.configuration
    if (VoipBridge.pendingIncoming !== pending || !meeting || !config) return
    const event: CallEvent = {
      type: 'meetingInvite', scope: config.scope, callId: pending.invite.callId, action,
      inviteId: meeting.inviteId, convId: meeting.convId, msgId: meeting.msgId,
      roomName: meeting.roomName, title: meeting.title, passcode: action === 'accept' ? meeting.passcode : '',
      mediaType: pending.answerMediaType, handoffExpiresAt: action === 'accept' ? Date.now() + 60_000 : undefined,
    }
    if (action !== 'presented') {
      VoipBridge.markMeetingInviteHandled(meeting.msgId)
      if (VoipBridge.pendingIncoming === pending) VoipBridge.dismissPendingIncoming()
    }
    VoipBridge.queue.push(event)
    if (VoipBridge.queue.length > 256) { const removed = VoipBridge.queue.shift(); if (removed) VoipBridge.diagnostic('queue', 'overflow', 'none', VoipBridge.diagnosticCategory(removed.type)) }
    const context = VoipBridge.context
    if (action === 'accept' && context && VoipBridge.background) {
      context.startAbility({ bundleName: context.abilityInfo.bundleName, moduleName: context.abilityInfo.moduleName,
        abilityName: 'EntryAbility' }).catch(() => {})
    }
  }
  private static keepIncomingControl(callId: string): void {
    if (!VoipBridge.background || !VoipBridge.business()) return
    if (!VoipBridge.incomingControlDelay) {
      try {
        const delay = backgroundTaskManager.requestSuspendDelay('Process incoming call control', () => {
          VoipBridge.releaseIncomingControl(callId)
        })
        VoipBridge.incomingControlDelay = { callId, requestId: delay.requestId }
      } catch (_) {}
    }
    if (!VoipBridge.socket || Date.now() > VoipBridge.imControlDeadline) {
      try { VoipBridge.startStream() }
      catch (_) {}
    }
  }
  private static releaseIncomingControl(callId?: string): void {
    const delay = VoipBridge.incomingControlDelay
    if (!delay || (callId !== undefined && callId !== delay.callId)) return
    VoipBridge.incomingControlDelay = null
    try { backgroundTaskManager.cancelSuspendDelay(delay.requestId) } catch (_) {}
  }
  private static watchMeetingRoom(pending: PendingIncoming, roomName: string): void {
    if (VoipBridge.pendingIncoming !== pending || pending.action || !roomName || Date.now() + 20000 >= pending.invite.expiresAt) return
    pending.meetingStatusTimer = setTimeout(async () => {
      const config = VoipBridge.configuration
      if (!config || VoipBridge.pendingIncoming !== pending || pending.action || Date.now() >= pending.invite.expiresAt) return
      const room = await VoipBridge.request(`/api/instant-message/meetings/public/rooms/${encodeURIComponent(roomName)}`, '', true, config)
        .catch((): CallData | null => null)
      if (VoipBridge.pendingIncoming !== pending || pending.action) return
      if (room?.status === 2 || room?.status === 3) VoipBridge.reportMeetingInvitation(pending, 'timeout')
      else VoipBridge.watchMeetingRoom(pending, roomName)
    }, 20000)
  }
  private static expirePendingIncoming(pending: PendingIncoming): void {
    if (VoipBridge.pendingIncoming !== pending) return
    if (pending.meeting) VoipBridge.reportMeetingInvitation(pending, 'timeout')
    else VoipBridge.dismissPendingIncoming()
  }
  static async incoming(info: pushCommon.VoIPInfo): Promise<void> {
    VoipBridge.restore()
    const delivery = VoipBridge.pushDelivery(info)
    if (!delivery) {
      return
    }
    const id = delivery.callId
    // A push can wake the process before its expired ringing timers run.
    const pending = VoipBridge.pendingIncoming
    if (pending && pending.invite.expiresAt <= Date.now()) VoipBridge.expirePendingIncoming(pending)
    const livePending = VoipBridge.pendingIncoming
    if (livePending && id === livePending.nativeId) {
      return
    }
    const invite = VoipBridge.pushInvitation(delivery.data)
    if (!invite) {
      if (id === VoipBridge.nativeId) return
      await voipCall.reportIncomingCallError(id, voipCall.VoipCallFailureCause.OTHER)
      return
    }
    let current = VoipBridge.current
    if (!VoipBridge.pendingIncoming && current?.state === 'ringing' && current.calleeId === VoipBridge.configuration?.userId &&
      current.expiresAt <= Date.now()) {
      VoipBridge.finish('timeout', false)
      current = VoipBridge.current
    }
    if (invite.scene !== 'meeting' && current?.callId === invite.callId && current.convId === invite.convId &&
      current.msgId === invite.msgId && current.calleeId === invite.calleeId &&
      (current.state !== 'ringing' || current.mediaType === invite.mediaType)) {
      VoipBridge.backfillCallerAvatar(current, VoipBridge.avatarReference(invite.senderAvatar))
    }
    if (id === VoipBridge.nativeId) {
      return
    }
    if (VoipBridge.pendingIncoming || VoipBridge.nativeId || VoipBridge.reportedInvitations.has(invite.callId) ||
      (current && (invite.scene === 'meeting' || current.callId !== invite.callId || current.state !== 'ringing'))) {
      await voipCall.reportIncomingCallError(id, voipCall.VoipCallFailureCause.ROUTE_BUSY); return
    }
    await VoipBridge.presentIncoming(invite, id)
  }
  static async presentIncoming(invite: PushInvitation, id: string, verifiedCall: CallData | null = null): Promise<void> {
    const meeting = invite.scene === 'meeting'
    const pending: PendingIncoming = { invite, nativeId: id, action: '', answerMediaType: 'audio',
      timer: -1 }
    pending.timer = setTimeout(() => VoipBridge.expirePendingIncoming(pending), invite.expiresAt - Date.now())
    VoipBridge.pendingIncoming = pending
    VoipBridge.keepIncomingControl(invite.callId)
    try {
      const verification = verifiedCall ? Promise.resolve<ResolvedIncoming | null>({ call: verifiedCall, callerAvatar: verifiedCall.callerAvatar }) :
        VoipBridge.resolvePushInvitation(pending).catch((): ResolvedIncoming | null => null)
      const identity = await VoipBridge.incomingIdentity(verification, pending)
      if (identity.invalid) throw new Error('CALL_INVITATION_FAILED')
      const avatar = identity.picture
      const picture = avatar ?? await image.createPixelMap(new Uint8Array([61, 89, 139, 255]).buffer, { size: { width: 1, height: 1 }, pixelFormat: image.PixelMapFormat.RGBA_8888 })
      try {
        if (VoipBridge.pendingIncoming !== pending) {
          if (!verifiedCall) await voipCall.reportIncomingCallError(id, voipCall.VoipCallFailureCause.OTHER)
          return
        }
        const displayName = (identity.callerName || (typeof invite.displayName === 'string' ? invite.displayName.trim() : '')).slice(0, 80)
        const result = await voipCall.reportIncomingCall({ callId: id, voipCallType: invite.mediaType === 'video' ? voipCall.VoipCallType.VOIP_CALL_VIDEO : voipCall.VoipCallType.VOIP_CALL_VOICE,
          userName: displayName || VoipBridge.configuration?.callLabel || 'Nuwax', userProfile: picture,
          abilityName: meeting ? 'EntryAbility' : 'NuwaxVoipMediaAbility',
          voipCallState: voipCall.VoipCallState.VOIP_CALL_STATE_RINGING, showBannerForIncomingCall: true, isConferenceCall: meeting,
          isVoiceAnswerSupported: true, isUserMuteRingToneAllowed: true })
        if (result !== voipCall.ErrorReason.ERROR_NONE) {
          throw new Error('CALL_SYSTEM_UNAVAILABLE')
        }
      } finally { picture.release() }
      if (VoipBridge.pendingIncoming !== pending) {
        VoipBridge.reportState(voipCall.VoipCallState.VOIP_CALL_STATE_DISCONNECTED, id)
        return
      }
      // The system identifier and business identifier represent the same call in different APIs.
      VoipBridge.nativeId = id
      VoipBridge.rememberCallId(VoipBridge.reportedInvitations, invite.callId)
      const resolved = await verification
      if (VoipBridge.pendingIncoming !== pending) return
      if (!resolved || invite.expiresAt <= Date.now() || VoipBridge.terminal.has(invite.callId)) {
        VoipBridge.dismissPendingIncoming()
        return
      }
      if (resolved.meeting) {
        pending.meeting = resolved.meeting
        if (!pending.action && !pending.ringtoneMuted) VoipBridge.startIncomingRingtone(invite.callId, invite.expiresAt)
        VoipBridge.reportMeetingInvitation(pending, pending.action || 'presented')
        VoipBridge.watchMeetingRoom(pending, resolved.meeting.roomName)
        return
      }
      const call = resolved.call
      if (!call) { VoipBridge.dismissPendingIncoming(); return }
      VoipBridge.clearPendingIncoming()
      if (!VoipBridge.reconcileVerifiedAvatar(call)) VoipBridge.adopt(call, pending.microphoneEnabled ?? true)
      else if (pending.microphoneEnabled !== undefined) VoipBridge.setMicrophone(pending.microphoneEnabled)
      if (VoipBridge.current?.callId !== call.callId) {
        VoipBridge.releaseIncomingControl(call.callId)
        VoipBridge.reportState(voipCall.VoipCallState.VOIP_CALL_STATE_DISCONNECTED)
        VoipBridge.nativeId = ''
      } else if (pending.action) {
        VoipBridge.action(pending.action, pending.answerMediaType, pending.action === 'accept')
      } else if (VoipBridge.current.state === 'ringing' && !pending.ringtoneMuted) {
        VoipBridge.startIncomingRingtone(invite.callId, invite.expiresAt)
      }
    } catch (error) {
      if (VoipBridge.pendingIncoming !== pending) return
      if (!verifiedCall && VoipBridge.nativeId !== id) voipCall.reportIncomingCallError(id, voipCall.VoipCallFailureCause.OTHER).catch(() => {})
      VoipBridge.dismissPendingIncoming()
      if (verifiedCall) VoipBridge.adopt(verifiedCall, pending.microphoneEnabled ?? true)
      VoipBridge.emit('error', 'CALL_INVITATION_FAILED')
    }
  }
  static systemEvent(info: voipCall.VoipCallUiEventInfo): void {
    const pending = VoipBridge.pendingIncoming?.nativeId === info.callId ? VoipBridge.pendingIncoming : null
    if (!pending && info.callId !== VoipBridge.nativeId) return
    const event = info.voipCallUiEvent
    const callId = pending?.invite.callId ?? VoipBridge.current?.callId ?? ''
    if (event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_VOICE_ANSWER || event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_VIDEO_ANSWER) {
      const media = event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_VIDEO_ANSWER ? 'video' : 'audio'
      if (pending && pending.action) return
      VoipBridge.reportState(voipCall.VoipCallState.VOIP_CALL_STATE_ANSWERED, info.callId)
      if (pending) {
        pending.action = 'accept'; pending.answerMediaType = media
        if (pending.meeting) VoipBridge.reportMeetingInvitation(pending, 'accept')
      }
      else VoipBridge.action('accept', media, true)
    } else if (event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_REJECT || event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_HANGUP) {
      VoipBridge.stopIncomingRingtone(callId)
      if (pending) {
        pending.action = 'reject'
        if (pending.meeting) VoipBridge.reportMeetingInvitation(pending, 'reject')
      }
      else VoipBridge.action(event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_REJECT ? 'reject' : 'end')
    } else if (event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_MUTE_RINGTONE) {
      if (pending) pending.ringtoneMuted = true
      VoipBridge.stopIncomingRingtone(callId)
    } else if (pending?.invite.scene === 'meeting') return
    else if (event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_MUTED || event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_UNMUTED) {
      const enabled = event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_UNMUTED
      if (pending) pending.microphoneEnabled = enabled
      else VoipBridge.setMicrophone(enabled)
    } else if (event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_SPEAKER_ON || event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_SPEAKER_OFF) {
      VoipBridge.speaker(event === voipCall.VoipCallUiEvent.VOIP_CALL_EVENT_SPEAKER_ON, true, false)
    }
  }
  static reportState(state: voipCall.VoipCallState, id: string = VoipBridge.nativeId, mediaType: string = ''): void {
    if (!id) return
    const pending = VoipBridge.pendingIncoming
    const callId = pending?.nativeId === id ? pending.invite.callId : id === VoipBridge.nativeId ? VoipBridge.current?.callId : undefined
    if (callId && state !== voipCall.VoipCallState.VOIP_CALL_STATE_RINGING) VoipBridge.stopIncomingRingtone(callId)
    if (state === voipCall.VoipCallState.VOIP_CALL_STATE_ANSWERED) {
      if (VoipBridge.answeredNativeId === id) return
      VoipBridge.answeredNativeId = id
    }
    const report = mediaType
      ? voipCall.reportCallStateChange(id, state, mediaType === 'video' ? voipCall.VoipCallType.VOIP_CALL_VIDEO : voipCall.VoipCallType.VOIP_CALL_VOICE)
      : voipCall.reportCallStateChange(id, state)
    report.catch(() => {})
  }
  static refreshAudioRoute(): void {
    const call = VoipBridge.current
    if (!call) return
    let route = ''
    try {
      const routing = audio.getAudioManager().getRoutingManager()
      const devices = routing.getPreferredOutputDeviceForRendererInfoSync({
        usage: VoipBridge.nativeVoiceCallId === call.callId ? audio.StreamUsage.STREAM_USAGE_VOICE_COMMUNICATION :
          audio.StreamUsage.STREAM_USAGE_MUSIC,
        rendererFlags: 0,
      })
      const callAudio = VoipBridge.callAudioRouting
      const type = devices[0]?.deviceType ?? (callAudio?.callId === call.callId ? callAudio.currentDevice : undefined)
      if (type === audio.DeviceType.SPEAKER) route = 'speaker'
      else if (type === audio.DeviceType.EARPIECE) route = 'earpiece'
      else if (type === audio.DeviceType.BLUETOOTH_SCO || type === audio.DeviceType.BLUETOOTH_A2DP) route = 'bluetooth'
      else if (type === audio.DeviceType.WIRED_HEADSET || type === audio.DeviceType.WIRED_HEADPHONES ||
        type === audio.DeviceType.USB_HEADSET) route = 'headset'
    } catch (_) {}
    if (route === VoipBridge.audioRoute) return
    VoipBridge.audioRoute = route
    VoipBridge.speakerEnabled = route === 'speaker'
    VoipBridge.emit('audioRoute')
    VoipBridge.emit('speaker', '', undefined, '', VoipBridge.speakerEnabled)
  }
  /** ArkWeb's remote WebRTC renderer uses the music route on HarmonyOS. */
  private static async setCallAudioDevice(id: string, enabled: boolean): Promise<void> {
    let routing = VoipBridge.callAudioRouting
    if (!routing) {
      const manager = audio.getAudioManager()
      const session = manager.getSessionManager()
      const devices = manager.getRoutingManager().getPreferredOutputDeviceForRendererInfoSync({
        usage: audio.StreamUsage.STREAM_USAGE_MUSIC, rendererFlags: 0,
      })
      let enhanced: audio.AudioDeviceEnhanceManager | undefined
      try {
        const available = manager.getDeviceEnhanceManager?.()
        if (available?.isEnhancedRoutingSupported()) enhanced = available
      } catch (_) {}
      const listener = (event: audio.CurrentOutputDeviceChangedEvent): void => {
        const active = VoipBridge.callAudioRouting
        if (!active || active.callId !== id || VoipBridge.current?.callId !== id) return
        active.currentDevice = event.devices[0]?.deviceType
        VoipBridge.refreshAudioRoute()
      }
      routing = {
        callId: id, session, listener, ownsSession: false, enhancedSelected: false,
        previousMediaDevice: devices[0], enhanced,
        previousDevice: session.isAudioSessionActivated() ? session.getDefaultOutputDevice() : audio.DeviceType.DEFAULT,
      }
      session.on('currentOutputDeviceChanged', listener)
      VoipBridge.callAudioRouting = routing
    }
    const session = routing.session
    if (!session.isAudioSessionActivated()) {
      session.setAudioSessionScene(audio.AudioSessionScene.AUDIO_SESSION_SCENE_VOICE_COMMUNICATION)
      await session.activateAudioSession({ concurrencyMode: audio.AudioConcurrencyMode.CONCURRENCY_MIX_WITH_OTHERS })
      routing.ownsSession = true
    }
    if (VoipBridge.current?.callId !== id) return
    await session.setDefaultOutputDevice(enabled ? audio.DeviceType.SPEAKER : audio.DeviceType.EARPIECE)
    if (VoipBridge.current?.callId !== id) return
    if (routing.enhanced) {
      const target = enabled ? audio.DeviceType.SPEAKER : audio.DeviceType.EARPIECE
      const device = audio.getAudioManager().getRoutingManager()
        .getAvailableDevices(audio.DeviceUsage.CALL_OUTPUT_DEVICES).find(item => item.deviceType === target)
      if (!device) throw new Error('CALL_AUDIO_OUTPUT_UNAVAILABLE')
      await routing.enhanced.selectOutputDevice(device)
      routing.enhancedSelected = true
    }
  }
  private static restoreCallAudioDevice(id: string): void {
    VoipBridge.audioRouteWork = VoipBridge.audioRouteWork.then(async () => {
      const routing = VoipBridge.callAudioRouting
      if (!routing || routing.callId !== id) return
      VoipBridge.callAudioRouting = undefined
      const session = routing.session
      try { session.off('currentOutputDeviceChanged', routing.listener) } catch (_) {}
      try {
        if (routing.enhancedSelected && routing.previousMediaDevice) {
          try { await routing.enhanced?.selectOutputDevice(routing.previousMediaDevice) } catch (_) {}
        }
        await session.setDefaultOutputDevice(routing.previousDevice)
      } finally {
        if (routing.ownsSession && session.isAudioSessionActivated()) await session.deactivateAudioSession()
      }
    }).catch(() => {})
  }
  static speaker(enabled: boolean, manual: boolean = true, reportSystem: boolean = true): void {
    const call = VoipBridge.current, id = call?.callId, run = VoipBridge.generation
    if (!id || (!manual && VoipBridge.audioRouteChosen)) return
    if (manual) VoipBridge.audioRouteChosen = true
    const serial = ++VoipBridge.audioRouteSerial
    const live = (): boolean => run === VoipBridge.generation && id === VoipBridge.current?.callId &&
      serial === VoipBridge.audioRouteSerial
    VoipBridge.audioRoutePending = true
    VoipBridge.emit('audioRoutePending', '', undefined, '', true)
    VoipBridge.audioRouteWork = VoipBridge.audioRouteWork.then(async () => {
      if (!live()) return
      VoipBridge.refreshAudioRoute()
      if (!manual && (VoipBridge.audioRoute === 'bluetooth' || VoipBridge.audioRoute === 'headset')) return
      await VoipBridge.setCallAudioDevice(id, enabled)
      if (live() && manual && reportSystem && VoipBridge.nativeId) {
        try {
          await voipCall.reportCallAudioEventChange(VoipBridge.nativeId, enabled ?
            voipCall.CallAudioEvent.AUDIO_EVENT_SPEAKER_ON : voipCall.CallAudioEvent.AUDIO_EVENT_SPEAKER_OFF)
        } catch (_) {}
      }
    }).catch(() => {
      if (live() && manual) VoipBridge.emit('error', 'CALL_AUDIO_ROUTE_FAILED')
    }).finally(() => {
      if (!live()) return
      VoipBridge.refreshAudioRoute()
      VoipBridge.audioRoutePending = false
      VoipBridge.emit('audioRoutePending', '', undefined, '', false)
      VoipBridge.syncOutgoingRingtone()
    })
  }
  static startTask(): void {
    const context = VoipBridge.mediaContext, run = VoipBridge.generation, id = VoipBridge.current?.callId
    if (!context || !id) return
    VoipBridge.taskWork = VoipBridge.taskWork.then(async () => {
      if (run !== VoipBridge.generation || VoipBridge.current?.callId !== id || VoipBridge.taskCallId === id) return
      const agent = await wantAgent.getWantAgent({ wants: [{ bundleName: context.abilityInfo.bundleName, abilityName: 'NuwaxVoipMediaAbility' }], actionType: wantAgent.OperationType.START_ABILITY, requestCode: 9090, actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG] })
      if (run !== VoipBridge.generation || VoipBridge.current?.callId !== id || VoipBridge.mediaContext !== context) return
      await backgroundTaskManager.startBackgroundRunning(context, backgroundTaskManager.BackgroundMode.VOIP, agent)
      VoipBridge.taskCallId = id
      VoipBridge.taskContext = context
    }).catch(() => {
      if (run !== VoipBridge.generation || VoipBridge.current?.callId !== id) return
      VoipBridge.emit('error', 'CALL_BACKGROUND_UNAVAILABLE')
      VoipBridge.action('end')
    })
  }
  static stopTask(id: string): void {
    // Wait for a pending start before stopping its owning Ability's background task.
    VoipBridge.taskWork = VoipBridge.taskWork.then(async () => {
      const context = VoipBridge.taskContext
      if (!context || VoipBridge.taskCallId !== id) return
      VoipBridge.taskCallId = ''
      VoipBridge.taskContext = null
      try {
        await backgroundTaskManager.stopBackgroundRunning(context)
      } catch (_) {}
    })
  }
  static finish(reason: string = '', notifyRemote: boolean = true): void {
    VoipBridge.stopObservingCellularCalls()
    VoipBridge.clearPendingIncoming()
    VoipBridge.releaseIncomingControl()
    VoipBridge.stopIncomingRingtone()
    VoipBridge.stopOutgoingRingtone()
    VoipBridge.pendingSystemAnswer = null
    VoipBridge.nativeHandoffCallId = ''
    const call = VoipBridge.current
    if (notifyRemote && call && VoipBridge.business()) VoipBridge.notifyBusinessEnd(call, reason)
    if (notifyRemote && !VoipBridge.business() && call && reason && reason !== 'answeredElsewhere' && reason !== 'sessionChanged') {
      const action = call.state === 'ringing' ? (call.calleeId === VoipBridge.configuration?.userId ? 'reject' : 'cancel') : 'end'
      VoipBridge.request(`/${call.callId}/actions`, JSON.stringify({ action, actionId: util.generateRandomUUID() })).catch(() => {})
    }
    const id = call?.callId
    if (id) VoipBridge.rememberCallId(VoipBridge.terminal, id)
    if (VoipBridge.expiry >= 0) clearTimeout(VoipBridge.expiry)
    VoipBridge.media(JSON.stringify({ op: 'disconnect', callId: id })); VoipBridge.commands = []
    VoipBridge.reportState(voipCall.VoipCallState.VOIP_CALL_STATE_DISCONNECTED); VoipBridge.nativeId = ''
    if (id) {
      VoipBridge.restoreCallAudioDevice(id)
      VoipBridge.stopTask(id)
    }
    if (reason) VoipBridge.emit('localEnded', '', undefined, reason)
    VoipBridge.lastMediaEndReason = call ? reason : ''
    VoipBridge.current = null; VoipBridge.mediaId = ''; VoipBridge.connected = false; VoipBridge.reconnecting = false; VoipBridge.peerReady = false; VoipBridge.answering = ''
    VoipBridge.cameraSwitching = false; VoipBridge.remoteVideo = false; VoipBridge.audioRoutePending = false
    VoipBridge.mediaIssues.clear()
    VoipBridge.listeners.forEach(callback => callback())
    const context = VoipBridge.mediaContext
    if (!context) return
    // 前台短暂展示结束原因。窗口已收起时也要销毁，且不能拉起消息主页。
    if (!VoipBridge.mediaForeground) { VoipBridge.closeEndedMedia(); return }
    setTimeout(() => {
      if (VoipBridge.mediaContext === context) VoipBridge.closeEndedMedia()
    }, 300)
  }
  static rememberCallId(ids: Set<string>, id: string): void {
    ids.add(id)
    if (ids.size > 128) ids.delete(ids.values().next().value)
  }
  static reset(): void {
    if (VoipBridge.current) VoipBridge.action(VoipBridge.current.state === 'ringing' && VoipBridge.current.calleeId === VoipBridge.configuration?.userId ? 'reject' : 'end')
    VoipBridge.generation++; VoipBridge.stopSocket(); VoipBridge.stream?.destroy(); VoipBridge.stream = null
    if (VoipBridge.retry >= 0) clearTimeout(VoipBridge.retry)
    VoipBridge.finish('sessionChanged'); if (VoipBridge.queue.length > 0) VoipBridge.diagnostic('queue', 'reset')
    VoipBridge.configuration = null; VoipBridge.terminal.clear(); VoipBridge.reportedInvitations.clear()
    VoipBridge.handledMeetingMessages.clear()
    VoipBridge.queue = []; VoipBridge.cursor = ''; VoipBridge.diagnosticEnabled = false
    VoipBridge.background = true
    try { asset.removeSync(VoipBridge.sessionQuery(true)) } catch (_) {}
    try { asset.removeSync(VoipBridge.sessionQuery(false)) } catch (_) {}
  }
}

export class VoipJavaScriptProxy { postMessage(raw: string): void { VoipBridge.mediaEvent(raw) } }
