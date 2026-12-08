#!/usr/bin/env python3
"""Træn MobileNetV2-baseret klassifikator på PC; eksportér TFLite til Pi 3.

Data-mapper: dataset/train/<klasse>/*.jpg, dataset/val/<klasse>/*.jpg,
og (valgfrit) dataset/test/<klasse>/*.jpg.
"""
import argparse
import csv
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description="Træn og eksportér billedklassifikationsmodel")
    parser.add_argument("--dataset", type=Path, default=Path("dataset"))
    parser.add_argument("--out", type=Path, default=Path("models"))
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--no-pretrained", action="store_true", help="Undgå vægtdownload (træning fra bunden)")
    parser.add_argument("--check-dataset", action="store_true", help="Indlæs og kontrollér alle splits uden træning")
    args = parser.parse_args()
    try:
        import tensorflow as tf
    except ImportError as exc:
        raise SystemExit("TensorFlow mangler. Installer kravene i requirements-train.txt på en PC") from exc

    tf.keras.utils.set_random_seed(42)
    if args.epochs < 1:
        parser.error("--epochs skal være >= 1")
    image_size = (160, 160)

    def load(split: str, shuffle: bool):
        path = args.dataset / split
        if not path.is_dir():
            raise SystemExit(f"Mappe mangler: {path}")
        return tf.keras.utils.image_dataset_from_directory(
            path, image_size=image_size, batch_size=args.batch_size,
            label_mode="int", shuffle=shuffle, seed=42 if shuffle else None,
        )

    train = load("train", True)
    val = load("val", False)
    classes = train.class_names
    if classes != val.class_names:
        raise SystemExit(f"Klassenavne er forskellige mellem train ({classes}) og val ({val.class_names})")
    if len(classes) < 2:
        raise SystemExit("Opret mindst to klasser, og gerne 'tom' som separat klasse")
    test_path = args.dataset / "test"
    test = None
    if test_path.is_dir() and any(p.is_dir() for p in test_path.iterdir()):
        test = load("test", False)
        if test.class_names != classes:
            raise SystemExit("Test-klasser skal være identiske med train-klasser")
    if args.check_dataset:
        for split, data in [("train", train), ("val", val), ("test", test)]:
            if data is not None:
                count = sum(int(xs.shape[0]) for xs, _ in data)
                if count < 1:
                    raise SystemExit(f"Ingen billeder i split: {split}")
                print(f"{split}: {count} billeder, klasser: {', '.join(classes)}")
        return
    # Data skal være 0..255, som de også er ved inference. Normalisering i modellen.
    autotune = tf.data.AUTOTUNE
    train = train.prefetch(autotune)
    val = val.prefetch(autotune)
    backbone = tf.keras.applications.MobileNetV2(
        input_shape=(*image_size, 3), include_top=False,
        alpha=0.35, weights=None if args.no_pretrained else "imagenet",
    )
    # Med fortrænede vægte fryses backbone (transfer learning: kun det sidste lag trænes).
    # Uden fortrænede vægte er backbone tilfældig støj, så den SKAL trænes – ellers
    # lærer modellen intet og gætter (fx 33 % ved 3 klasser).
    backbone.trainable = args.no_pretrained
    inp = tf.keras.Input(shape=(*image_size, 3), name="rgb_0_255")
    x = tf.keras.layers.Rescaling(scale=1.0 / 127.5, offset=-1.0)(inp)
    # training=False holder BatchNorm i inferens-tilstand – korrekt for fortrænede vægte,
    # men en tilfældigt initialiseret backbone skal have lov at lære sine BatchNorm-statistikker.
    x = backbone(x, training=None if args.no_pretrained else False)
    x = tf.keras.layers.GlobalAveragePooling2D()(x)
    x = tf.keras.layers.Dropout(0.2)(x)
    out = tf.keras.layers.Dense(len(classes), activation="softmax")(x)
    model = tf.keras.Model(inp, out)
    model.compile(
        optimizer=tf.keras.optimizers.Adam(learning_rate=0.001),
        loss=tf.keras.losses.SparseCategoricalCrossentropy(), metrics=["accuracy"],
    )
    history = model.fit(train, validation_data=val, epochs=args.epochs)
    args.out.mkdir(parents=True, exist_ok=True)
    model.save(args.out / "udlaan_model.keras")
    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    lite = converter.convert()
    (args.out / "udlaan_model.tflite").write_bytes(lite)
    (args.out / "labels.txt").write_text("\n".join(classes) + "\n", encoding="utf-8")
    (args.out / "traening.json").write_text(
        json.dumps({"classes": classes, "train_accuracy": history.history.get("accuracy"),
                    "val_accuracy": history.history.get("val_accuracy"),
                    "train_loss": history.history.get("loss"),
                    "val_loss": history.history.get("val_loss")}, indent=2), encoding="utf-8",
    )
    print(f"Færdig: {args.out / 'udlaan_model.tflite'}")

    if test is not None:
        true_labels = []
        predicted_labels = []
        for xs, ys in test:
            preds = model.predict(xs, verbose=0).argmax(axis=1)
            true_labels.extend(ys.numpy().tolist())
            predicted_labels.extend(preds.tolist())
        # Konfusionsmatrix uden ekstra scikit-learn-afhængighed.
        matrix = [[0] * len(classes) for _ in classes]
        for actual, predicted in zip(true_labels, predicted_labels):
            matrix[actual][predicted] += 1
        out_file = args.out / "confusion_matrix.csv"
        with out_file.open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["faktisk / forudsagt", *classes])
            for label, row in zip(classes, matrix):
                writer.writerow([label, *row])
        accuracy = sum(a == b for a, b in zip(true_labels, predicted_labels)) / len(true_labels)
        print(f"Testnøjagtighed på hold-out-billeder: {accuracy:.1%}. Matrix: {out_file}")


if __name__ == "__main__":
    main()
