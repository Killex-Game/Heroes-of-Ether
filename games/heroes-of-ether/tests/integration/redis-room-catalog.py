"""Standalone integration test. Starts its own loopback Redis and in-memory game."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import uuid

GAME = Path(__file__).resolve().parents[2]
CATALOG = GAME / "deployment" / "arena-discovery"
sys.path.insert(0, str(CATALOG))
import room_catalog as catalog
from redis import Redis
from redis.exceptions import RedisError


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(5)


def until(condition, timeout=9):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            value = condition()
            if value:
                return value
        except RedisError:
            pass
        time.sleep(0.05)
    raise AssertionError("Timed out waiting for isolated test service")


class RoomCatalogueTest(unittest.TestCase):
    def test_discovery_ownership_and_recovery(self):
        executable = os.environ.get("KILLEX_TEST_REDIS_SERVER") or shutil.which("redis-server")
        self.assertTrue(executable, "Set KILLEX_TEST_REDIS_SERVER to a local Redis executable")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        password = uuid.uuid4().hex
        url = f"redis://:{password}@127.0.0.1:{port}/0"
        client = Redis.from_url(url, decode_responses=True, socket_timeout=1,
                                retry=catalog.Retry(catalog.NoBackoff(), 0))
        self.addCleanup(client.close)
        def start_redis():
            proc = subprocess.Popen([executable, "--bind", "127.0.0.1", "--port", str(port),
                                     "--save", "", "--appendonly", "no", "--requirepass", password],
                                    cwd=tmp.name, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.addCleanup(stop, proc)
            until(client.ping)
            self.assertIsNone(proc.poll())
            return proc
        server = start_redis()
        lease = catalog.key("test", "ownership")
        self.assertTrue(catalog.publish(client, lease, "a", [], 300))
        self.assertTrue(catalog.publish(client, lease, "a", [], 300))
        self.assertFalse(catalog.publish(client, lease, "b", [], 300))
        self.assertGreater(client.pttl(lease), 0)
        until(lambda: not client.exists(lease))
        self.assertTrue(catalog.publish(client, lease, "b", [], 5000))
        self.assertFalse(catalog.release(client, lease, "a"))
        self.assertFalse(catalog.publish(client, lease, "a", [], 300))
        self.assertTrue(catalog.release(client, lease, "b"))

        node = os.environ.get("KILLEX_TEST_NODE") or "node"
        game_js = """
          const {createGameServer}=require('./server');
          const app=createGameServer({arenaPolicy:require('./config/arena-rooms.json'),testBots:{enabled:false}});
          app.httpServer.listen(0,'127.0.0.1',()=>console.log(app.httpServer.address().port));
        """
        game = subprocess.Popen([node, "-e", game_js], cwd=GAME, text=True, stdout=subprocess.PIPE)
        self.addCleanup(game.stdout.close)
        self.addCleanup(stop, game)
        game_port = int(game.stdout.readline().strip())
        expected = catalog.local_rooms(game_port)
        self.assertEqual({r["group"] for r in expected}, {"sandbox", "glade", "arena"})
        self.assertTrue(any(r["joinable"] for r in expected))
        command = [sys.executable, str(CATALOG / "room_catalog.py"), "--namespace", "test"]
        env = dict(os.environ, KILLEX_ROOM_REDIS_URL=url, PYTHONDONTWRITEBYTECODE="1")
        publisher = subprocess.Popen(command + ["publish", "one", "--port", str(game_port)], env=env)
        self.addCleanup(stop, publisher)
        def visible():
            return catalog.list_nodes(client, "test", ["one", "offline"]) == {"one": expected}
        until(visible)
        listing = subprocess.check_output(command + ["list", "one", "offline"], env=env)
        self.assertEqual(json.loads(listing), {"one": expected})
        duplicate = subprocess.run(command + ["publish", "one", "--port", str(game_port)],
                                   env=env, capture_output=True, timeout=7)
        self.assertNotEqual(duplicate.returncode, 0)
        self.assertTrue(visible())
        stop(server)
        self.assertEqual(catalog.local_rooms(game_port), expected)
        # A fresh player can reserve a seat and receive successive v18 frames during an outage.
        join_js = """
          const WS = require('ws');
          const wire = require('./public/shared/arena-wire');
          const url = 'http://127.0.0.1:' + process.argv[1];
          (async () => {
            const profile = await fetch(url + '/api/profile');
            const cookie = profile.headers.getSetCookie()[0].split(';')[0];
            const reservation = await fetch(url + '/api/arena-reservations', {method:'POST',
              headers:{cookie,'content-type':'application/json'},
              body:JSON.stringify({requestId:crypto.randomUUID()})});
            if (!reservation.ok) throw Error('Reservation failed: ' + reservation.status);
            const seat = await reservation.json();
            const decoder = new wire.Decoder();
            const ws = new WS(url.replace('http:', 'ws:') + seat.wsPath,
              [wire.ROOM_HEADER_PROTOCOL, 'ticket.' + seat.ticket], {headers:{cookie}});
            let frames = 0, playerId;
            ws.on('message', raw => {
              const msg = JSON.parse(raw);
              if (msg.type === 'welcome') playerId = msg.id;
              if (msg.type !== 'state') return;
              const frame = decoder.decode(msg);
              if (!playerId || !frame.players.some(p => p.id === playerId)) throw Error('Missing player');
              ws.send(JSON.stringify({type:'stateAck', sequence:frame.stateSequence}));
              if (++frames === 6) ws.close();
            });
            ws.on('close', () => { if (frames < 6) process.exitCode = 1; });
          })().catch(() => {process.exitCode = 1;});
        """
        subprocess.run([node, "-e", join_js, str(game_port)], cwd=GAME, check=True, timeout=9)
        time.sleep(catalog.INTERVAL_SECONDS + 0.2)
        self.assertIsNone(publisher.poll())
        start_redis()
        until(lambda: "one" in catalog.list_nodes(client, "test", ["one"]))
        stop(game)
        until(lambda: catalog.list_nodes(client, "test", ["one"]) == {})


if __name__ == "__main__":
    unittest.main()
