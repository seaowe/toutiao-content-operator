import subprocess, time, os, socket, sys

edge_path = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if not os.path.exists(edge_path):
    edge_path = r'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
print('Edge exists:', os.path.exists(edge_path))

# Kill existing
r = subprocess.run(['taskkill', '/F', '/IM', 'msedge.exe', '/T'],
                   capture_output=True, timeout=10, text=True)
print('taskkill done')
time.sleep(3)

userdata = r'C:\Users\Administrator\AppData\Local\Temp\edge_debug_profile'
os.makedirs(userdata, exist_ok=True)

port = 9222
args = [
    edge_path,
    '--remote-debugging-port=' + str(port),
    '--no-first-run',
    '--no-default-browser-check',
    '--user-data-dir=' + userdata
]
print('Launching Edge...')
proc = subprocess.Popen(args)
print('PID:', proc.pid)

for i in range(30):
    time.sleep(1)
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(1)
    result = s.connect_ex(('127.0.0.1', port))
    s.close()
    if result == 0:
        print('CDP port', port, 'UP after', i+1, 's')
        try:
            import urllib.request
            resp = urllib.request.urlopen('http://127.0.0.1:' + str(port) + '/json/version', timeout=5)
            print('Info:', resp.read().decode()[:300])
        except Exception as e:
            print('HTTP error:', e)
        sys.exit(0)

print('FAILED after 30s')
