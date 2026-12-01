"""theme-daemon: a tiny local pub/sub WebSocket server, so anything can tell anything else "this changed".

  theme-daemon serve              run the server (127.0.0.1:8765, or $THEMED_PORT)
  theme-daemon pub theme changed  publish "changed" on the topic "theme"

Protocol, JSON text frames:
  client -> server  {"op": "sub", "topic": "theme"}
                    {"op": "pub", "topic": "theme", "data": <anything>}
  server -> client  {"topic": "theme", "data": <anything>}   (to every subscriber of that topic)

Some topics have a state provider (STATE below): subscribing to one answers immediately with the
current state, and any publish on it broadcasts the current state instead of the publisher's data.
"theme" works this way: its state is {"css": "file:///.../current/obs.css"}, so clients never have
to work out where the theme lives.

Needs `pip install websockets`, imported lazily so `import themed` works without it.
"""
import asyncio
import json
import os
import pathlib
import sys

from lib import ACTIVE_DIR

HOST = "127.0.0.1"
PORT = int(os.environ.get("THEMED_PORT", "8765"))

STATE = {
    "theme": lambda: {"css": pathlib.Path(ACTIVE_DIR, "obs.css").as_uri()},
}


async def serve():
    import websockets
    subs = {}  # topic -> set of connections

    async def handler(ws):
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                    op, topic = msg["op"], msg["topic"]
                except (ValueError, KeyError, TypeError):
                    continue
                provider = STATE.get(topic)
                if op == "sub":
                    subs.setdefault(topic, set()).add(ws)
                    if provider:
                        await ws.send(json.dumps({"topic": topic, "data": provider()}))
                elif op == "pub":
                    data = provider() if provider else msg.get("data")
                    websockets.broadcast(subs.get(topic, ()), json.dumps({"topic": topic, "data": data}))
        finally:
            for s in subs.values():
                s.discard(ws)

    # Origin "null" is what a page opened from file:// sends; None is a script with no Origin.
    # Anything else (a website open in your browser) is refused; add an origin here if you hit InvalidOrigin.
    async with websockets.serve(handler, HOST, PORT, origins=[None, "null", "https://firefox.localhost"]):
        print(f"themed: listening on ws://{HOST}:{PORT}", file=sys.stderr)
        await asyncio.Future()


def publish(topic, data=None):
    """Publish one message. Never raises: if the server isn't running there is nobody to tell."""
    try:
        from websockets.sync.client import connect
        with connect(f"ws://{HOST}:{PORT}", open_timeout=2) as ws:
            ws.send(json.dumps({"op": "pub", "topic": topic, "data": data}))
    except ConnectionRefusedError as e:
        print(f"themed: not published ({type(e).__name__}: {e}) - is theme-daemon running?", file=sys.stderr)
    except Exception as e:
        print(f"themed: not published ({type(e).__name__}: {e})", file=sys.stderr)


if __name__ == "__main__":
    if sys.argv[1:2] == ["serve"]:
        try:
            asyncio.run(serve())
        except KeyboardInterrupt:
            pass
    elif sys.argv[1:2] == ["pub"] and len(sys.argv) >= 3:
        publish(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
    else:
        sys.exit(__doc__)
