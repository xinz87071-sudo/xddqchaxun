"""Read-only source inventory. No runtime/config/credential reads or execution."""
import ast
import json
from pathlib import Path
import re


def build_registry():
    directory = Path(__file__).resolve().parent
    root = directory.parents[1]
    files = {p.name: p for p in directory.glob('*.py') if not p.name.startswith('test_') and p.name != '__init__.py'}
    modules = {p.stem: p.name for p in files.values()}
    dependencies = {}
    has_main = {}
    for name, p in files.items():
        tree = ast.parse(p.read_text(encoding='utf-8-sig'))
        names = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import): names.update(alias.name.split('.')[-1] for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                names.add((node.module or '').split('.')[-1])
                names.update(alias.name for alias in node.names)
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value in files:
                names.add(Path(node.value).stem)
        dependencies[name] = sorted({modules[n] for n in names if n in modules and modules[n] != name})
        has_main[name] = any(isinstance(n, ast.FunctionDef) and n.name == 'main' for n in tree.body)
    references = set()
    for p in (root/'server').rglob('*.ts'):
        if p.name.endswith('.test.ts'): continue
        references.update(re.findall(r"[\"']([a-zA-Z_0-9]+\.py)[\"']", p.read_text(encoding='utf-8')))
    missing = references - files.keys()
    if missing:
        raise ValueError('Server references missing runtime scripts: ' + ', '.join(sorted(missing)))
    web = set(references)
    todo = list(web)
    while todo:
        for dep in dependencies[todo.pop()]:
            if dep not in web: web.add(dep); todo.append(dep)
    return {'schemaVersion': 1, 'serverReferencedScripts': sorted(references),
            'migrationExceptions': {'login_and_collect_cross_region.py': 'ADB UI login remains a separate explicit legacy flow; its material capture crosses the gateway, but pre-capture UI login is not migrated.'},
            'scripts': {name: {'role': 'web-entry' if name in references else 'web-support' if name in web else 'cli-or-maintenance' if has_main[name] else 'library-or-research',
                              'dependencies': dependencies[name]} for name in sorted(files)}}


if __name__ == '__main__':
    print(json.dumps(build_registry(), ensure_ascii=False, indent=2))
