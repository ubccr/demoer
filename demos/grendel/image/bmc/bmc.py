"""A Redfish BMC on each node's BMC address: DMTF's Redfish-Mockup-Server, except that ComputerSystem.Reset powers the node's VM through node-vm and PowerState reports it."""

import json
import logging
import re
import subprocess
import sys
import threading
import types
from http.server import HTTPServer

MOCKUP_SERVER = "/opt/redfish-mockup-server"
# grequests is only used to deliver test events, and importing it would monkey-patch sockets with gevent.
sys.modules["grequests"] = types.ModuleType("grequests")
sys.path.insert(0, MOCKUP_SERVER)
import redfishMockupServer as rms  # noqa: E402

RESET = re.compile(r"^/redfish/v1/Systems/[^/]+/Actions/ComputerSystem\.Reset/?$")
SYSTEM = re.compile(r"/Systems/[^/]+/index\.json$")

nodes = {}
for line in open("/etc/grendel-demo/nodes.tsv"):
    name, _mac, bmc_ip = line.split()
    nodes[bmc_ip] = name
state = {name: {} for name in nodes.values()}


def node_vm(*args):
    return subprocess.run(["/usr/local/sbin/node-vm", *args], capture_output=True, text=True)


class Handler(rms.RfMockupServer):
    @property
    def node(self):
        return nodes[self.connection.getsockname()[0]]

    # The mockup keeps PATCHed resources in a class-wide dict; one per node keeps each BMC's changes to itself.
    @property
    def patchedLinks(self):
        return state[self.node]

    def get_cached_link(self, path):
        ok, payload = super().get_cached_link(path)
        if ok and SYSTEM.search(path):
            payload = {**payload, "HostName": self.node, "PowerState": node_vm("status", self.node).stdout.strip() or "Off"}
        return ok, payload

    def do_POST(self):
        if not RESET.match(self.path.split("?")[0]):
            return super().do_POST()
        length = int(self.headers.get("content-length") or 0)
        try:
            reset_type = json.loads(self.rfile.read(length) or b"{}").get("ResetType", "On")
        except ValueError:
            reset_type = None
        result = node_vm("power", reset_type or "", self.node)
        if result.returncode == 0:
            self.send_response(204)
            self.end_headers()
            return
        body = json.dumps({"error": {"code": "Base.1.0.ActionParameterNotSupported", "message": result.stderr.strip()}}).encode()
        self.send_response(400)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        sys.stderr.write(f"bmc {self.node}: {fmt % args}\n")


def serve(address):
    server = HTTPServer((address, 80), Handler)
    server.mockDir = f"{MOCKUP_SERVER}/public-rackmount1"
    server.shortForm = True
    server.testEtagFlag = False
    server.headers = False
    server.timefromJson = False
    server.responseTime = 0
    server.serve_forever()


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    # The mockup logs every request with its headers, Authorization included, at INFO; the handler's log_message keeps one line per request.
    rms.logger.setLevel(logging.WARNING)
    for address in nodes:
        threading.Thread(target=serve, args=(address,), daemon=True).start()
    print(f"Redfish BMCs for {len(nodes)} nodes on port 80 of {', '.join(nodes)}", flush=True)
    threading.Event().wait()
