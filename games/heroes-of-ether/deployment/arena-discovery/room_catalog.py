"""Publish short-lived ordinary-arena availability from one local game process."""
import argparse
import http.client
import json
import os
import re
import signal
import sys
import threading
import uuid

import redis
from redis.backoff import NoBackoff
from redis.retry import Retry


LEASE_MS = 15_000
INTERVAL_SECONDS = 4
MAX_ROOMS = 128
PUBLISH = """
local owner = redis.call('HGET', KEYS[1], 'owner')
if owner and owner ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'owner', ARGV[1], 'rooms', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
"""
RELEASE = """
if redis.call('HGET', KEYS[1], 'owner') == ARGV[1] then
    return redis.call('DEL', KEYS[1])
end
return 0
"""


def identifier(value):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", value):
        raise ValueError("Invalid catalogue identifier")
    return value


def key(namespace, node):
    return f"killex:{identifier(namespace)}:ordinary-rooms:{identifier(node)}"


def room_summary(rooms):
    if not isinstance(rooms, list) or len(rooms) > MAX_ROOMS:
        raise ValueError("Invalid room list")
    result, seen = [], set()
    for room in rooms:
        if not isinstance(room, dict):
            raise ValueError("Invalid room")
        room_id, group = room.get("id"), room.get("group", "all")
        if (not isinstance(room_id, str) or not re.fullmatch(r"arena-[1-9][0-9]{0,3}", room_id)
                or room_id in seen or group not in ("all", "sandbox", "glade", "arena")):
            raise ValueError("Invalid room identity")
        playing, reserved, capacity = (room.get(k) for k in ("playing", "reserved", "capacity"))
        if (any(type(n) is not int or n < 0 for n in (playing, reserved, capacity))
                or not 1 <= capacity <= 1000 or type(room.get("joinable")) is not bool):
            raise ValueError("Invalid room counts")
        seen.add(room_id)
        result.append(dict(id=room_id, group=group, playing=playing, reserved=reserved,
                           capacity=capacity, joinable=room["joinable"] and playing + reserved < capacity))
    return result


def local_rooms(port):
    # Direct loopback, without cookies, HTTP proxies, redirects or profile creation.
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
    def get(path):
        conn.request("GET", path)
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("Game unavailable")
        raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("Game response too large")
        document = json.loads(raw)
        if not isinstance(document, dict):
            raise ValueError("Invalid game response")
        return document
    try:
        if get("/api/arena/availability").get("ready") is not True:
            raise ValueError("Game unavailable")
        return room_summary(get("/api/test-mode")["arenas"])
    finally:
        conn.close()


def publish(client, node_key, owner, rooms, ttl_ms=LEASE_MS):
    payload = json.dumps(rooms, separators=(",", ":"))
    return bool(client.eval(PUBLISH, 1, node_key, owner, payload, ttl_ms))


def release(client, node_key, owner):
    return bool(client.eval(RELEASE, 1, node_key, owner))


def list_nodes(client, namespace, nodes):
    # Only configured node names; no global key scan and no user-supplied route.
    with client.pipeline(transaction=False) as pipe:
        for node in nodes:
            pipe.hget(key(namespace, node), "rooms")
        values = pipe.execute()
    return {node: room_summary(json.loads(value)) for node, value in zip(nodes, values)
            if value is not None}


def serve(client, node_key, port, stopped):
    owner = uuid.uuid4().hex
    previous = None
    try:
        while not stopped.is_set():
            try:
                try:
                    rooms = local_rooms(port)
                except (OSError, http.client.HTTPException, ValueError, KeyError):
                    rooms = None
                if rooms is None:
                    release(client, node_key, owner)
                    state = "local game unavailable"
                elif not publish(client, node_key, owner, rooms):
                    raise SystemExit("Another publisher owns this node ID")
                else:
                    state = "publishing"
            except redis.RedisError:
                state = "Redis unavailable"
            if state != previous:
                print(state, file=sys.stderr, flush=True)
                previous = state
            stopped.wait(INTERVAL_SECONDS)
    finally:
        try:
            release(client, node_key, owner)
        except redis.RedisError:
            pass  # The entry expires even if the publisher cannot release it.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--namespace", type=identifier, required=True)
    commands = parser.add_subparsers(dest="command", required=True)
    writer = commands.add_parser("publish")
    writer.add_argument("node", type=identifier)
    writer.add_argument("--port", type=int, required=True, help="Local game HTTP port")
    reader = commands.add_parser("list")
    reader.add_argument("nodes", type=identifier, nargs="+")
    args = parser.parse_args()
    if args.command == "publish" and not 1 <= args.port <= 65535:
        parser.error("Invalid game port")
    if args.command == "list" and len(args.nodes) > 128:
        parser.error("At most 128 node IDs per query")
    url = os.environ.get("KILLEX_ROOM_REDIS_URL")
    if not url:
        parser.error("Set KILLEX_ROOM_REDIS_URL")
    with redis.Redis.from_url(url, decode_responses=True, socket_timeout=1,
                              socket_connect_timeout=1, retry=Retry(NoBackoff(), 0)) as client:
        if args.command == "list":
            try:
                print(json.dumps(list_nodes(client, args.namespace, args.nodes)))
            except redis.RedisError:
                raise SystemExit("Redis unavailable") from None
            return
        stopped = threading.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: stopped.set())
        serve(client, key(args.namespace, args.node), args.port, stopped)


if __name__ == "__main__":
    main()
