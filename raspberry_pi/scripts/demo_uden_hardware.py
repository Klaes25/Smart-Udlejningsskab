#!/usr/bin/env python3
"""Prøv F11/F12 med falske genkendelsesresultater. Kun Python-standardbibliotek."""
from pathlib import Path
import argparse
import json
from udlaan_ml.workflow import registrer_aflevering


def main():
    parser = argparse.ArgumentParser(description="Simulér en aflevering uden kamera/model")
    parser.add_argument("--expected", default="raspberry_pi", help="Forventet genstandstype")
    parser.add_argument("--predicted", default="raspberry_pi", help="Simuleret ML-resultat")
    parser.add_argument("--confidence", type=float, default=0.94, help="Simuleret score, 0..1")
    parser.add_argument("--threshold", type=float, default=0.85)
    parser.add_argument("--door-closed", action="store_true", help="Simulér magnetkontakt: lukket")
    parser.add_argument("--db", type=Path, default=Path("data/udlaan.db"))
    args = parser.parse_args()
    event = registrer_aflevering(
        args.db, forventet_type=args.expected, genkendt_type=args.predicted,
        sikkerhed=args.confidence, laage_lukket=args.door_closed, graense=args.threshold,
    )
    print(json.dumps(event.som_dict(), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
