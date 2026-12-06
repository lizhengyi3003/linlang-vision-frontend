import { onBeforeUnmount, ref, watch } from 'vue'
import { businessReady, connection, ensureAvailable, probeStatus } from './api'

export function useCamera() {
  const devices = ref<MediaDeviceInfo[]>([])
  const device = ref('')
  const active = ref(false)
  const message = ref('')
  const streamState = ref('')
  let stream: MediaStream | undefined
  let socket: WebSocket | undefined
  let timer: number | undefined
  let preview: HTMLVideoElement | undefined
  let busy = false
  let generation = 0

  async function refreshDevices() {
    if (!businessReady.value) return
    const run = generation
    if (navigator.mediaDevices) {
      const found = await navigator.mediaDevices.enumerateDevices()
      if (run !== generation || !businessReady.value) return
      devices.value = found.filter(item => item.kind === 'videoinput')
      if (!device.value || !devices.value.some(item => item.deviceId === device.value)) {
        device.value = devices.value.find(item => /FHD|integrated|front/i.test(item.label))?.deviceId
          ?? devices.value[0]?.deviceId ?? ''
      }
    }
  }

  function stop() {
    generation += 1
    active.value = false
    streamState.value = ''
    window.clearInterval(timer)
    socket?.close(1000)
    stream?.getTracks().forEach(track => track.stop())
    socket = undefined
    stream = undefined
    if (preview) preview.srcObject = null
    preview = undefined
    busy = false
  }

  function connect(run: number) {
    if (run !== generation || !preview || !businessReady.value) return
    streamState.value = '连接中'
    const video = preview
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const connection = new WebSocket(protocol + '//' + location.host + '/ws/cameras/laptop/ingest')
    socket = connection
    const canvas = document.createElement('canvas')
    canvas.width = 1280
    canvas.height = 720
    const context = canvas.getContext('2d')
    if (!context) {
      stop()
      message.value = '无法创建摄像头画布'
      return
    }
    let inFlight = false
    connection.onopen = () => {
      if (socket !== connection) return
      message.value = ''
      streamState.value = '采集中'
      timer = window.setInterval(() => {
        if (socket !== connection || connection.readyState !== WebSocket.OPEN
            || connection.bufferedAmount || video.readyState < 2 || inFlight || busy) return
        context.fillStyle = '#000'
        context.fillRect(0, 0, canvas.width, canvas.height)
        const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
        const width = video.videoWidth * scale
        const height = video.videoHeight * scale
        context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
        busy = true
        canvas.toBlob(blob => {
          if (socket !== connection) return
          busy = false
          if (blob && blob.size <= 393216 && connection.readyState === WebSocket.OPEN) {
            inFlight = true
            connection.send(blob)
          }
        }, 'image/jpeg', 0.72)
      }, 200)
    }
    connection.onmessage = () => { inFlight = false }
    connection.onclose = event => {
      if (socket !== connection || run !== generation) return
      window.clearInterval(timer)
      busy = false
      if (event.code === 4403 || event.code === 4409 || event.code === 1009) {
        stop()
        message.value = event.code === 4409 ? '这路摄像头正在由另一个会话采集' : '视频连接已停止，请检查权限'
      } else {
        stop()
        message.value = '推流连接中断，摄像头已释放；服务恢复后请手动开启'
        void probeStatus()
      }
    }
  }

  async function start() {
    if (active.value) return
    if (!ensureAvailable()) { message.value = '服务或登录状态尚未确认，暂不能启动采集'; return }
    message.value = ''
    if (!navigator.mediaDevices?.getUserMedia) {
      message.value = '请使用 HTTPS 或本机 localhost 打开系统以使用摄像头'
      return
    }
    const run = ++generation
    active.value = true
    streamState.value = '等待摄像头授权'
    try {
      const selected = device.value
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 1280 }, height: { ideal: 720 },
          ...(selected ? { deviceId: { exact: selected } } : { facingMode: 'user' }) },
      })
      if (run !== generation || !businessReady.value) { media.getTracks().forEach(track => track.stop()); return }
      stream = media
      media.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (run === generation) { stop(); message.value = '摄像头已断开' }
      })
      preview = document.createElement('video')
      preview.muted = true
      preview.playsInline = true
      preview.srcObject = media
      await preview.play()
      await refreshDevices().catch(() => undefined)
      if (run === generation && media.getVideoTracks()[0]?.getSettings().deviceId) {
        device.value = media.getVideoTracks()[0].getSettings().deviceId ?? ''
      }
      connect(run)
    } catch (error) {
      if (run !== generation) return
      stop()
      message.value = error instanceof DOMException && error.name === 'NotAllowedError'
        ? '浏览器拒绝了摄像头访问，请在站点设置中允许' : '无法打开摄像头，请检查设备是否已连接或正被使用'
    }
  }

  watch(() => [businessReady.value, connection.generation], () => { if (!businessReady.value || active.value) stop() }, { flush: 'sync' })
  onBeforeUnmount(stop)
  return { devices, device, active, message, streamState, refreshDevices, start, stop }
}

export type CameraControl = ReturnType<typeof useCamera>
