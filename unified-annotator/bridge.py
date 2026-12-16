"""本地桥接服务：扩展上报播放状态，面板下发截帧指令。绕开咪咕对 CDP 的反调试。"""
import json, threading, time
from http.server import BaseHTTPRequestHandler, HTTPServer

class Bridge:
    def __init__(self, port=18766):
        self.state = None; self.command = None; self.result = None; self._ok_at = 0
        bridge = self
        class H(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _send(self, obj):
                body = json.dumps(obj).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Private-Network", "true")
                self.send_header("Content-Length", str(len(body))); self.end_headers()
                self.wfile.write(body)
            def do_OPTIONS(self):
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Access-Control-Allow-Private-Network", "true")
                self.end_headers()
            def do_POST(self):
                data = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                if self.path == "/state":
                    # 多 frame 上报：只有带正片 video 的 frame 能覆盖状态/领取截帧指令，
                    # 顶层无 video 的上报不能把指令吞掉（腾讯播放器在 iframe 里）
                    if data.get("ok"):
                        bridge.state = data; bridge._ok_at = time.time()
                        cmd, bridge.command = bridge.command, None
                        self._send(cmd or {})
                    else:
                        if time.time() - bridge._ok_at > 2:
                            bridge.state = data
                        self._send({})
                elif self.path == "/capture_result":
                    bridge.result = data; self._send({})
                else: self._send({})
        self.server = HTTPServer(("127.0.0.1", port), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
    def request_capture(self, timeout=8):
        import time
        self.result = None; self.command = {"action": "capture"}
        deadline = time.time() + timeout
        while time.time() < deadline:
            if self.result is not None: return self.result
            time.sleep(0.1)
        return None
