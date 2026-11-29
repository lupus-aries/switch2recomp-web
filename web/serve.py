#!/usr/bin/env python3
# serve.py <dir> <port>: static files with Range and the COOP/COEP headers wasm threads need (test server)
import http.server, os, sys, re
class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin'); self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin'); self.send_header('Accept-Ranges', 'bytes'); self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, *a): pass
    def do_GET(self):
        rng = self.headers.get('Range'); p = self.translate_path(self.path)
        if not rng or not os.path.isfile(p): return super().do_GET()
        m = re.match(r'bytes=(\d+)-(\d*)', rng); size = os.path.getsize(p); a = int(m.group(1)); b = int(m.group(2)) if m.group(2) else size - 1
        b = min(b, size - 1)
        if a >= size: self.send_response(416); self.send_header('Content-Range', 'bytes */%d' % size); self.end_headers(); return
        self.send_response(206); self.send_header('Content-Type', 'application/octet-stream'); self.send_header('Content-Range', 'bytes %d-%d/%d' % (a, b, size))
        self.send_header('Content-Length', str(b - a + 1)); self.end_headers()
        with open(p, 'rb') as f: f.seek(a); self.wfile.write(f.read(b - a + 1))
http.server.ThreadingHTTPServer.daemon_threads = True
os.chdir(sys.argv[1]); http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[2])), H).serve_forever()
