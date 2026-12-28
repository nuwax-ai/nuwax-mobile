import { UIAbility, Want, AbilityConstant } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { VoipBridge } from '@uni_modules/nuwax-voip'

export default class NuwaxVoipMediaAbility extends UIAbility {
  onCreate(_want: Want, _launchParam: AbilityConstant.LaunchParam): void { VoipBridge.mediaContext = this.context }
  onWindowStageCreate(stage: window.WindowStage): void {
    stage.loadContent('pages/NuwaxVoipMedia').then(() => {
      if (VoipBridge.mediaContext !== this.context) return
      VoipBridge.mediaContentLoaded = true
      VoipBridge.resumeSystemAnswer()
      VoipBridge.resumeNativeMedia()
      stage.getMainWindow().then(mainWindow => mainWindow.setWindowSystemBarProperties({
        statusBarColor: '#00000000', statusBarContentColor: '#FFFFFF',
        navigationBarColor: '#00000000', navigationBarContentColor: '#FFFFFF'
      })).catch(() => {})
    }).catch(() => {
      if (VoipBridge.mediaContext === this.context && VoipBridge.closingMediaContext !== this.context) VoipBridge.finish('mediaHostFailed')
    })
  }
  onBackground(): void {
    VoipBridge.mediaForeground = false
    VoipBridge.syncOutgoingRingtone()
    VoipBridge.listeners.forEach(callback => callback())
    this.updateMediaVisibility(false)
  }
  onForeground(): void {
    if (!VoipBridge.current && !VoipBridge.pendingIncoming) { VoipBridge.closeEndedMedia(); return }
    VoipBridge.mediaForeground = true
    VoipBridge.syncOutgoingRingtone()
    VoipBridge.listeners.forEach(callback => callback())
    this.updateMediaVisibility(true)
    VoipBridge.resumeSystemAnswer()
    VoipBridge.resumeNativeMedia()
  }
  private updateMediaVisibility(foreground: boolean): void {
    if (VoipBridge.mediaVisibilityChanged) VoipBridge.mediaVisibilityChanged(foreground)
    else VoipBridge.media(JSON.stringify({ op: 'background', hidden: !foreground }))
  }
  onDestroy(): void {
    const closing = VoipBridge.closingMediaContext === this.context
    if (closing) VoipBridge.closingMediaContext = null
    if (VoipBridge.mediaContext !== this.context) return
    const callId = VoipBridge.current?.callId
    VoipBridge.controller = null; VoipBridge.mediaReady = false; VoipBridge.mediaContext = null
    VoipBridge.mediaVisibilityChanged = undefined
    VoipBridge.mediaForeground = false; VoipBridge.mediaContentLoaded = false
    VoipBridge.syncOutgoingRingtone()
    if (callId && VoipBridge.mediaId === callId && VoipBridge.nativeVoiceCallId !== callId) {
      // 主动销毁的旧窗口回调可能晚于新通话建立，不能挂断下一通。
      if (closing) VoipBridge.showMedia()
      else VoipBridge.action('end')
    }
  }
}
