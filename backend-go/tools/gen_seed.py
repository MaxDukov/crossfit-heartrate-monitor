#!/usr/bin/env python3
"""Конвертация Python-сидов (equipment/movements/wod_templates) в Go-слайсы.

Запуск из корня репозитория:
    python3 backend-go/tools/gen_seed.py
Выходные файлы перезаписываются в backend-go/internal/data/.
"""

import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "backend"))

from app.data.equipment import EQUIPMENT_SEED  # pylint: disable=wrong-import-position
from app.data.movements import MOVEMENTS_SEED  # pylint: disable=wrong-import-position
from app.data.wod_templates import WOD_TEMPLATES_SEED  # pylint: disable=wrong-import-position


def go_str(s):
    """Экранирует значение в Go-строковый литерал (None → пустая строка)."""
    if s is None:
        return ""
    return '"' + str(s).replace('\\', '\\\\').replace('"', '\\"') + '"'


def gen_equipment():
    """Генерирует equipment_gen.go из EQUIPMENT_SEED."""
    lines = []
    lines.append("package data")
    lines.append("")
    lines.append("// EquipmentSeed — каталог инвентаря (сгенерировано из app/data/equipment.py).")
    lines.append("var EquipmentSeed = []EquipmentItem{")
    for item in EQUIPMENT_SEED:
        lines.append(
            f"\t{{Key: {go_str(item['key'])}, Name: {go_str(item['name'])}, "
            f"Category: {go_str(item['category'])}, Icon: {go_str(item['icon'])}}},"
        )
    lines.append("}")
    return "\n".join(lines) + "\n"


def gen_movements():
    """Генерирует movements_gen.go из MOVEMENTS_SEED."""
    lines = []
    lines.append("package data")
    lines.append("")
    lines.append("// MovementsSeed — каталог движений (сгенерировано из app/data/movements.py).")
    lines.append("var MovementsSeed = []MovementItem{")
    for mv in MOVEMENTS_SEED:
        themes = ", ".join(go_str(t) for t in mv.get("themes", []))
        equip = ", ".join(go_str(k) for k in mv.get("equipment_keys", []))
        lines.append(
            f"\t{{Key: {go_str(mv['key'])}, Name: {go_str(mv['name'])}, "
            f"Modality: {go_str(mv['modality'])}, MuscleGroup: {go_str(mv['muscle_group'])}, "
            f"Themes: []string{{{themes}}}, EquipmentKeys: []string{{{equip}}}, "
            f"Difficulty: {go_str(mv['difficulty'])}, "
            f"ScalingBeginner: {go_str(mv.get('scaling_beginner', ''))}, "
            f"ScalingIntermediate: {go_str(mv.get('scaling_intermediate', ''))}}},"
        )
    lines.append("}")
    return "\n".join(lines) + "\n"


def gen_wod_templates():
    """Генерирует wod_templates_gen.go из WOD_TEMPLATES_SEED."""
    lines = []
    lines.append("package data")
    lines.append("")
    lines.append(
        "// WodTemplatesSeed — шаблоны тренировок "
        "(сгенерировано из app/data/wod_templates.py)."
    )
    lines.append("var WodTemplatesSeed = []WodTemplateItem{")
    for tpl in WOD_TEMPLATES_SEED:
        lines.append("\t{")
        benchmark = "true" if tpl["is_benchmark"] else "false"
        lines.append(
            f"\t\tName: {go_str(tpl['name'])}, Format: {go_str(tpl['format'])}, "
            f"DurationMin: {tpl['duration_min']}, Intensity: {go_str(tpl['intensity'])}, "
            f"Theme: {go_str(tpl['theme'])}, IsBenchmark: {benchmark},"
        )
        desc = tpl.get("description")
        if desc:
            lines.append(f"\t\tDescription: {go_str(desc)},")
        lines.append("\t\tMovements: []WodTemplateMovementItem{")
        for m in tpl.get("movements", []):
            parts = [
                f"\t\t\t{{MovementKey: {go_str(m['movement_key'])}, "
                f"MovementName: {go_str(m['movement_name'])}"
            ]
            if m.get("reps") is not None:
                parts.append(f"Reps: intPtr({m['reps']})")
            if m.get("weight_male") is not None:
                parts.append(f"WeightMale: intPtr({m['weight_male']})")
            if m.get("weight_female") is not None:
                parts.append(f"WeightFemale: intPtr({m['weight_female']})")
            parts.append(f"SortOrder: {m.get('sort_order', 0)}")
            if m.get("rounds_note"):
                parts.append(f"RoundsNote: {go_str(m['rounds_note'])}")
            lines.append("\t\t\t" + ", ".join(parts) + "},")
        lines.append("\t\t},")
        lines.append("\t},")
    lines.append("}")
    return "\n".join(lines) + "\n"


def main():
    """Перезаписывает сгенерированные Go-файлы в internal/data."""
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "internal", "data")
    os.makedirs(out_dir, exist_ok=True)

    files = {
        "equipment_gen.go": gen_equipment(),
        "movements_gen.go": gen_movements(),
        "wod_templates_gen.go": gen_wod_templates(),
    }
    for name, content in files.items():
        path = os.path.join(out_dir, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
        print(f"wrote {path} ({len(content.splitlines())} lines)")


if __name__ == "__main__":
    main()
