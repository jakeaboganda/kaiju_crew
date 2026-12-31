import Foundation
import Network

/// Runs the game server inside the app and keeps it reachable.
@MainActor
final class HostServer: ObservableObject {
    enum State: Equatable {
        case starting
        case ready(port: Int32)
        case failed(String)
    }

    @Published private(set) var state = State.starting
    /// This device's address on the Wi-Fi or its own hotspot; nil when phones have no way in.
    @Published private(set) var address: String?

    private var watch: Timer?
    private var browser: NWBrowser?

    func start() {
        guard watch == nil else { return }
        refreshAddress()
        watch = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refreshAddress() }
        }
        askForLocalNetwork()

        let root = Bundle.main.resourceURL!.appendingPathComponent("game").path
        let data = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path
        Task.detached {
            let port = kaiju_start(root, data, 8080)
            await MainActor.run { self.settle(port) }
        }
    }

    /// iOS closes a sleeping app's sockets. Rooms are still in memory, so reopening is enough.
    func wake() async {
        guard case .ready(let port) = state else { return }
        refreshAddress()
        if await answers(port) { return }
        let again = await Task.detached { kaiju_reopen() }.value
        settle(again)
    }

    private func settle(_ port: Int32) {
        switch port {
        case 1...: state = .ready(port: port)
        case -2: state = .failed("The game files could not be read. Install the app again.")
        default: state = .failed("The game server could not start (\(port)). Close the app and open it again.")
        }
    }

    private func answers(_ port: Int32) async -> Bool {
        var request = URLRequest(url: URL(string: "http://localhost:\(port)/api/health")!)
        request.timeoutInterval = 1.5
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let reply = try? await URLSession.shared.data(for: request)
        return (reply?.1 as? HTTPURLResponse)?.statusCode == 200
    }

    private func refreshAddress() {
        let now = Self.localAddress()
        guard now != address else { return }
        kaiju_set_host(now)
        address = now
    }

    /// Wi-Fi first, then this device's own hotspot, then a cable. Never the mobile network or a VPN:
    /// the players' phones cannot reach those.
    private static func localAddress() -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        var found: [String: String] = [:]
        for ptr in sequence(first: list, next: { $0?.pointee.ifa_next }) {
            guard let item = ptr?.pointee, let addr = item.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET),
                  item.ifa_flags & UInt32(IFF_UP | IFF_RUNNING) == UInt32(IFF_UP | IFF_RUNNING) else { continue }
            var text = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &text, socklen_t(text.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let ip = String(cString: text)
            if !ip.hasPrefix("169.254.") { found[String(cString: item.ifa_name)] = ip }
        }
        if let wifi = found["en0"] { return wifi }
        if let hotspot = found.first(where: { $0.key.hasPrefix("bridge") }) { return hotspot.value }
        return found.filter { $0.key.hasPrefix("en") }.min { $0.key < $1.key }?.value
    }

    /// Brings up the "find devices on your local network" question now, not in the middle of a game.
    private func askForLocalNetwork() {
        let b = NWBrowser(for: .bonjour(type: "_kaiju-crew._tcp", domain: nil), using: .tcp)
        b.start(queue: .main)
        browser = b
    }
}
