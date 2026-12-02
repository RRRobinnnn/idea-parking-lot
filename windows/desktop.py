"""Run the account backend for one desktop window, bound to its private browser session."""
import hmac
import mimetypes
import os
from pathlib import Path
import sys
import threading

from server import Handler, make_server


def run(data_dir):
    roots = Path(__file__).resolve().parent/'runtime/Lib/site-packages/certifi/cacert.pem'
    if roots.is_file():
        os.environ.setdefault('SSL_CERT_FILE', str(roots))
    # Windows file associations may override the MIME type required by Chromium.
    mimetypes.add_type('text/javascript', '.js')
    mimetypes.add_type('text/css', '.css')
    key = os.environ.pop("PARKING_WINDOW_KEY")
    if len(key) != 64:
        raise ValueError("窗口连接无效。")
    address = data_dir / "window-port.txt"
    # Keep the origin stable so offline drafts and login cookies survive restarts.
    port = int(address.read_text(encoding="ascii")) if address.exists() else 0
    if port and not 1024 <= port <= 65535:
        raise ValueError("本机端口配置无效。")
    with make_server("127.0.0.1", port, data_dir) as service:
        class WindowHandler(Handler):
            def parse_request(self):
                if not super().parse_request():
                    return False
                header = self.headers.get("X-Parking-Window", "")
                if self.headers.get("Host") != f"127.0.0.1:{service.server_port}" or not hmac.compare_digest(header.encode(), key.encode()):
                    self.send_error(403)
                    return False
                return True

            def log_message(self, *args):
                pass

        service.RequestHandlerClass = WindowHandler
        service.cookie_name = "parking_windows_account"
        if not port:
            temporary = address.with_suffix(".tmp")
            temporary.write_text(str(service.server_port), encoding="ascii")
            temporary.replace(address)
        print(service.server_port, flush=True)

        def watch_window():
            sys.stdin.buffer.read(1)
            service.shutdown()

        threading.Thread(target=watch_window, daemon=True).start()
        service.serve_forever(poll_interval=0.2)


if __name__ == "__main__":
    run(Path(sys.argv[1]))
