use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;

fn ask(port: i32, request: &str) -> String {
    let mut s = TcpStream::connect(("127.0.0.1", port as u16)).expect("the server answers");
    s.write_all(format!("{request} HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    out
}

#[test]
fn rooms_survive_a_reopened_door_and_links_use_the_given_address() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let data = std::env::temp_dir().join("kaiju-ios-test");
    let port = kaiju_ios::start(root.clone(), data.clone(), 0);
    assert!(port > 0, "start returned {port}");
    assert_eq!(kaiju_ios::start(root, data, 0), port, "a second start changes nothing");

    kaiju_server::set_lan_host(Some("192.168.1.50".into()));
    let made = ask(port, "POST /api/rooms");
    let code = made.split("\"code\":\"").nth(1).unwrap()[..4].to_string();
    assert!(made.contains(&format!("http://192.168.1.50:{port}/play?room={code}")), "{made}");

    assert_eq!(kaiju_ios::reopen(), port, "the QR code stays valid");
    assert!(ask(port, &format!("GET /api/rooms/{code}")).contains("200 OK"));
}
