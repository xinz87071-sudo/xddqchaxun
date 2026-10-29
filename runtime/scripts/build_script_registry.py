"""Read-only source inventory. No runtime/config/credential reads or execution."""
import ast
import json
from pathlib import Path
import re


def build_registry():
    directory = Path(__file__).resolve().parent
    root = directory.parents[1]
    files = {p.relative_to(directory).as_posix(): p for p in directory.rglob('*.py')
             if not p.name.startswith('test_') and '__pycache__' not in p.parts
             # Mirror the source-only exclusions in .gitignore; local debug
             # helpers must not change the registry in a clean release.
             and (p.parent != directory or not (
                 p.name.startswith('debug_') or p.name.endswith('_debug.py')
                 or p.name == 'render_index.py'
                 or (p.name.startswith('probe_') and p.stem != 'probe_union_list_target')))
             and (p.name != '__init__.py' or p.parent != directory)}
    modules = {}
    for name, path in files.items():
        dotted = name[:-3].replace('/', '.')
        if path.name == '__init__.py':
            dotted = dotted.removesuffix('.__init__')
        modules[dotted] = name
        if '/' not in name:
            modules['scripts.' + dotted] = name
    dependencies = {}
    has_main = {}
    for name, path in files.items():
        tree = ast.parse(path.read_text(encoding='utf-8-sig'))
        names = set()
        package = name.split('/')[:-1]
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ''
                if node.level:
                    prefix = package[:max(0, len(package) - node.level + 1)]
                    base = '.'.join([*prefix, base]) if base else '.'.join(prefix)
                names.add(base)
                for alias in node.names:
                    names.add(base + '.' + alias.name)
                    # Legacy from-scripts helper imports and plain-module imports.
                    if not node.level:
                        names.add(alias.name)
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value in files:
                names.add(node.value[:-3].replace('/', '.'))
        dependencies[name] = sorted({modules[n] for n in names if n in modules and modules[n] != name})
        has_main[name] = any(isinstance(n, ast.FunctionDef) and n.name == 'main' for n in tree.body)
    references = set()
    for path in (root/'server').rglob('*.ts'):
        if path.name.endswith('.test.ts'):
            continue
        references.update(re.findall(r"""["']([a-zA-Z_0-9]+\.py)["']""", path.read_text(encoding='utf-8')))
    missing = references - files.keys()
    if missing:
        raise ValueError('Server references missing runtime scripts: ' + ', '.join(sorted(missing)))
    web = set(references)
    todo = list(web)
    while todo:
        for dep in dependencies[todo.pop()]:
            if dep not in web:
                web.add(dep)
                todo.append(dep)
    return {
        'schemaVersion': 1,
        'serverReferencedScripts': sorted(references),
        'migrationExceptions': {},
        'scripts': {name: {
            'role': 'web-entry' if name in references else 'web-support' if name in web else
                    'cli-or-maintenance' if has_main[name] else 'library-or-research',
            'dependencies': dependencies[name],
        } for name in sorted(files)},
    }


if __name__ == '__main__':
    print(json.dumps(build_registry(), ensure_ascii=False, indent=2))
