#!/usr/bin/env python3
"""Kør et foto gennem TFLite og gem en afleveringshændelse lokalt.

--door-closed er en MANUEL simulering. I det færdige system skal lågens
status komme fra sensoren/mikrocontrolleren. Sikkerhed må ikke afhænge af CLI.
"""
import argparse
import json
import sys
from pathlib import Path
from udlaan_ml.classifier import BilledKlassifikator
from udlaan_ml.workflow import registrer_aflevering


def main():
    parser = argparse.ArgumentParser(description="Billedgenkendelse og afleveringskontrol")
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--expected", required=True, help="Klassenavn fra labels.txt")
    parser.add_argument("--door-closed", action="store_true", help="Simulér lukket låge")
    parser.add_argument("--model", type=Path, default=Path("models/udlaan_model.tflite"))
    parser.add_argument("--labels", type=Path, default=Path("models/labels.txt"))
    parser.add_argument("--threshold", type=float, default=0.85)
    parser.add_argument("--db", type=Path, default=Path("data/udlaan.db"))
    parser.add_argument("--mqtt-host", help="Valgfri broker, f.eks. localhost")
    parser.add_argument("--mqtt-port", type=int, default=1883)
    parser.add_argument("--mqtt-topic", default="udlaan/aflevering/resultat")
    args = parser.parse_args()
    try:
        model = BilledKlassifikator(args.model, args.labels)
        if args.expected not in model.labels:
            raise ValueError(f"Forventet type '{args.expected}' findes ikke i {model.labels}")
        prediction = model.forudsig(args.image)
        event = registrer_aflevering(
            args.db, forventet_type=args.expected,
            genkendt_type=prediction.label, sikkerhed=prediction.score,
            laage_lukket=args.door_closed, graense=args.threshold,
        )
        print(json.dumps(event.som_dict(), indent=2, ensure_ascii=False))
        if args.mqtt_host:
            from udlaan_ml.mqtt import publicer_haendelse
            publicer_haendelse(event.som_dict(), args.mqtt_host, args.mqtt_port, args.mqtt_topic)
            print("MQTT-besked sendt til broker. Lokal DB er den primære registrering.")
    except Exception as exc:
        print(f"Fejl: {exc}", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
