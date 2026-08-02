# -*- coding: utf-8 -*-
"""
Build S_UNION_DETAIL packet offline.
It only serializes bytes; it does not connect to any server.
"""
import argparse, struct

HEADER = 29099          # 0x71AB
MSG_ID_UNION_DETAIL = 22106


def varint(n: int) -> bytes:
    n = int(n)
    out = bytearray()
    while True:
        b = n & 0x7f
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def req_union_detail_payload(union_id: int, server_id: int) -> bytes:
    # proto2/protobuf wire format:
    # field 1 int64 unionId  => tag (1<<3)|0 = 0x08 + varint
    # field 2 int64 serverId => tag (2<<3)|0 = 0x10 + varint
    return b"\x08" + varint(union_id) + b"\x10" + varint(server_id)


def packet(player_id: int, union_id: int, server_id: int, msg_id: int = MSG_ID_UNION_DETAIL) -> bytes:
    payload = req_union_detail_payload(union_id, server_id)
    total_len = 18 + len(payload)
    # big-endian: uint16 header, uint32 length, uint32 msgId, uint64 playerId
    return struct.pack(">HIIQ", HEADER, total_len, msg_id, int(player_id)) + payload


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--player-id", type=int, required=True)
    ap.add_argument("--union-id", type=int, required=True)
    ap.add_argument("--server-id", type=int, required=True)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    b = packet(args.player_id, args.union_id, args.server_id)
    print("len", len(b))
    print("hex", b.hex())
    print("header_hex", b[:18].hex())
    print("payload_hex", b[18:].hex())
    if args.out:
        open(args.out, "wb").write(b)
        print("saved", args.out)

if __name__ == "__main__":
    main()
