"""Billedklassifikation fra en eksisterende TensorFlow Lite-model.

Modellen får RGB-pixels i intervallet 0..255. Normalisering ligger INDE i
modellen, som eksporteres af scripts/train_model.py.
"""
from pathlib import Path
from dataclasses import dataclass
import numpy as np
from PIL import Image


@dataclass(frozen=True)
class Prediction:
    label: str
    score: float
    alle_scores: dict[str, float]


def hent_interpreter():
    """Forsøg lille runtime først; fuld TensorFlow kan bruges på udviklings-PC."""
    try:
        from ai_edge_litert.interpreter import Interpreter
        return Interpreter
    except ImportError:
        pass
    try:
        from tflite_runtime.interpreter import Interpreter
        return Interpreter
    except ImportError:
        pass
    try:
        import tensorflow as tf
        return tf.lite.Interpreter
    except ImportError as exc:
        raise RuntimeError(
            "Ingen LiteRT/TFLite-interpreter fundet. Se README for installation."
        ) from exc


class BilledKlassifikator:
    def __init__(self, model_sti: Path, labels_sti: Path, traade: int = 2):
        model_sti = Path(model_sti)
        labels_sti = Path(labels_sti)
        if not model_sti.is_file() or not labels_sti.is_file():
            raise FileNotFoundError(
                "Model eller labels.txt mangler. Træn/eksportér modellen først på PC."
            )
        self.labels = [s.strip() for s in labels_sti.read_text(encoding="utf-8").splitlines() if s.strip()]
        Interpreter = hent_interpreter()
        self.interpreter = Interpreter(model_path=str(model_sti), num_threads=traade)
        self.interpreter.allocate_tensors()
        self.input_info = self.interpreter.get_input_details()[0]
        self.output_info = self.interpreter.get_output_details()[0]
        shape = self.input_info["shape"]
        if len(shape) != 4 or shape[0] != 1 or shape[-1] != 3:
            raise ValueError(f"Uventet model-input: {shape}")
        self.hoejde = int(shape[1])
        self.bredde = int(shape[2])
        output_shape = self.output_info["shape"]
        if int(output_shape[-1]) != len(self.labels):
            raise ValueError("Antal labels matcher ikke model-output")

    def forudsig(self, billede_sti: Path) -> Prediction:
        with Image.open(billede_sti) as im:
            rgb = im.convert("RGB").resize((self.bredde, self.hoejde), Image.Resampling.BILINEAR)
            # Vores træningsmodel håndterer normalisering i Keras-grafen.
            pixels = np.asarray(rgb, dtype=np.float32)[None, ...]
        dtype = self.input_info["dtype"]
        if np.issubdtype(dtype, np.integer):
            scale, zero = self.input_info["quantization"]
            if scale == 0:
                raise ValueError("Ugyldig input-kvantisering")
            vals = np.rint(pixels / scale + zero)
            bounds = np.iinfo(dtype)
            pixels = np.clip(vals, bounds.min, bounds.max).astype(dtype)
        else:
            pixels = pixels.astype(dtype)
        self.interpreter.set_tensor(self.input_info["index"], pixels)
        self.interpreter.invoke()
        scores = self.interpreter.get_tensor(self.output_info["index"])[0]
        if np.issubdtype(scores.dtype, np.integer):
            scale, zero = self.output_info["quantization"]
            scores = (scores.astype(np.float32) - zero) * scale
        scores = scores.astype(float)
        idx = int(np.argmax(scores))
        return Prediction(
            label=self.labels[idx], score=float(scores[idx]),
            alle_scores={key: float(val) for key, val in zip(self.labels, scores)},
        )
