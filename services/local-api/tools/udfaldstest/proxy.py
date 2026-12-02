"""Minimal HTTP CONNECT-proxy til udfaldstesten. Brug: proxy.py <port> <vært:port>.

Tillader kun forbindelser til den angivne vært og videresender krypteret TLS-trafik uden at se indholdet."""
import asyncio
import sys



async def pipe(r, w):
    try:
        while data := await r.read(65536):
            w.write(data)
            await w.drain()
    finally:
        w.close()


async def handle(r, w):
    linje = (await r.readline()).decode(errors="replace").split()
    while (await r.readline()) not in (b"\r\n", b""):
        pass
    if len(linje) < 2 or linje[0] != "CONNECT" or linje[1] != sys.argv[2]:
        w.write(b"HTTP/1.1 403 Forbidden\r\n\r\n")
        w.close()
        return
    print("CONNECT", linje[1], flush=True)
    host, port = linje[1].rsplit(":", 1)
    ur, uw = await asyncio.open_connection(host, int(port))
    w.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
    await w.drain()
    await asyncio.gather(pipe(r, uw), pipe(ur, w), return_exceptions=True)


async def main():
    server = await asyncio.start_server(handle, "127.0.0.1", int(sys.argv[1]))
    async with server:
        await server.serve_forever()


asyncio.run(main())
