
// ===== Socialka: CallService (iOS) — appended to AppDelegate.swift by ios-native/apply.py =====
import AVFoundation

@objc(CallServicePlugin)
public class CallServicePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CallServicePlugin"
    public let jsName = "CallService"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hideSplash", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isIgnoringBatteryOptimizations", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBatterySettings", returnType: CAPPluginReturnPromise)
    ]

    private var active = false
    private var silentPlayer: AVAudioPlayer?
    private var observers: [NSObjectProtocol] = []

    // One second of silent 8 kHz mono PCM, looped, so the audio session always has active output.
    private static func silentWav() -> Data {
        let sampleRate: UInt32 = 8000
        let dataSize = sampleRate * 2
        var d = Data()
        func u32(_ v: UInt32) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 4)) }
        func u16(_ v: UInt16) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 2)) }
        d.append("RIFF".data(using: .ascii)!); u32(36 + dataSize)
        d.append("WAVE".data(using: .ascii)!)
        d.append("fmt ".data(using: .ascii)!); u32(16); u16(1); u16(1); u32(sampleRate); u32(sampleRate * 2); u16(2); u16(16)
        d.append("data".data(using: .ascii)!); u32(dataSize)
        d.append(Data(count: Int(dataSize)))
        return d
    }

    private func activateSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default,
                                    options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker])
            try session.setActive(true)
        } catch {
            CAPLog.print("CallService: audio session error \(error.localizedDescription)")
        }
        if silentPlayer == nil {
            silentPlayer = try? AVAudioPlayer(data: CallServicePlugin.silentWav())
            silentPlayer?.numberOfLoops = -1
            silentPlayer?.volume = 0
        }
        if silentPlayer?.isPlaying != true { silentPlayer?.play() }
    }

    private func addObservers() {
        removeObservers()
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let self = self, self.active,
                  let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
            self.activateSession()
        })
        observers.append(nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self, self.active else { return }
            self.silentPlayer = nil
            self.activateSession()
        })
        observers.append(nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self, self.active else { return }
            self.activateSession()
        })
    }

    private func removeObservers() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
    }

    @objc func start(_ call: CAPPluginCall) {
        active = true
        DispatchQueue.main.async {
            self.activateSession()
            self.addObservers()
            call.resolve(["started": true])
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        active = false
        DispatchQueue.main.async {
            self.removeObservers()
            self.silentPlayer?.stop()
            self.silentPlayer = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            call.resolve(["stopped": true])
        }
    }

    @objc func hideSplash(_ call: CAPPluginCall) { call.resolve() }

    // No battery-optimization prompt on iOS: report "ignoring" so the hint stays hidden.
    @objc func isIgnoringBatteryOptimizations(_ call: CAPPluginCall) { call.resolve(["value": true]) }

    @objc func openBatterySettings(_ call: CAPPluginCall) { call.resolve(["opened": false]) }
}

class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(CallServicePlugin())
    }
}
