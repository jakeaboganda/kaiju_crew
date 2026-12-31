import AVFoundation
import SwiftUI

@main
struct KaijuHostApp: App {
    init() {
        // Game sound plays even with the ringer switched off.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    var body: some Scene {
        WindowGroup { HostView() }
    }
}

struct HostView: View {
    @StateObject private var server = HostServer()
    @Environment(\.scenePhase) private var scenePhase
    @State private var reload = 0
    @State private var fresh = false
    @State private var confirmNew = false
    @State private var started = false
    @State private var stuck = false

    private let amber = Color(red: 1, green: 0.61, blue: 0.26)

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            switch server.state {
            case .starting:
                ProgressView("Starting the hangar…").tint(amber).foregroundStyle(.white)
            case .failed(let why):
                notice("exclamationmark.triangle.fill", "Kaiju Crew can't start", why)
            case .ready(let port):
                if started || server.address != nil {
                    stage(port)
                } else {
                    notice("wifi.exclamationmark", "Join a Wi-Fi network",
                           "Everyone's phone has to be on the same Wi-Fi as this device. No Wi-Fi? Turn on Personal Hotspot in Settings and let the phones join it.")
                }
            }
        }
        .preferredColorScheme(.dark)
        .statusBarHidden()
        .persistentSystemOverlays(.hidden)
        .task { server.start() }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            UIApplication.shared.isIdleTimerDisabled = true
            Task { await server.wake() }
        }
        // The QR code holds this device's address: print a new one when the network changes.
        .onChange(of: server.address) { old, new in
            guard old != nil || started, new != nil else { return }
            fresh = false
            reload += 1
        }
    }

    private func stage(_ port: Int32) -> some View {
        Stage(url: URL(string: "http://localhost:\(port)/tv?q=mobile")!, reload: reload, fresh: fresh) { stuck = $0 }
            .modifier(EdgeToEdge())
            .onAppear { started = true }
            .overlay(alignment: .leading) { menu }
            .overlay(alignment: .top) {
                if server.address == nil {
                    Label("No Wi-Fi: phones can't reach this device", systemImage: "wifi.slash")
                        .font(.callout.bold()).padding(.horizontal, 16).padding(.vertical, 10)
                        .background(.red, in: Capsule()).padding(.top, 64)
                }
            }
            .overlay {
                if stuck {
                    notice("tv.slash", "The picture is gone, the game is not",
                           "Still trying to bring it back. If that takes too long, close the app and open it again to start a new game.")
                        .background(.black)
                }
            }
            .confirmationDialog("Start a new game?", isPresented: $confirmNew, titleVisibility: .visible) {
                Button("New game", role: .destructive) { fresh = true; reload += 1 }
            } message: {
                Text("This room closes and every phone has to scan the new code.")
            }
    }

    private var menu: some View {
        Menu {
            Button("New game", systemImage: "plus.circle") { confirmNew = true }
            Button("Reload screen", systemImage: "arrow.clockwise") { fresh = false; reload += 1 }
            Section("Keep this app open while you play") {}
        } label: {
            Image(systemName: "ellipsis").rotationEffect(.degrees(90))
                .font(.title3.bold()).foregroundStyle(.white)
                .frame(width: 30, height: 64)
                .background(.black.opacity(0.45), in: UnevenRoundedRectangle(bottomTrailingRadius: 10, topTrailingRadius: 10))
                .contentShape(Rectangle())
        }
        .opacity(0.6)
        .accessibilityLabel("Game menu")
    }

    private func notice(_ icon: String, _ title: String, _ text: String) -> some View {
        VStack(spacing: 16) {
            Image(systemName: icon).font(.system(size: 54)).foregroundStyle(amber)
            Text(title).font(.title.bold())
            Text(text).multilineTextAlignment(.center).foregroundStyle(.secondary).frame(maxWidth: 460)
        }
        .foregroundStyle(.white).padding(32)
    }
}

/// An iPad has no notch, so the fight fills the glass; on an iPhone it stays clear of the camera.
private struct EdgeToEdge: ViewModifier {
    func body(content: Content) -> some View {
        if UIDevice.current.userInterfaceIdiom == .pad { content.ignoresSafeArea() } else { content }
    }
}
