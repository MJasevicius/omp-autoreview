#!/bin/sh
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
demo=/tmp/omp-autoreview-demo

rm -rf "$demo"
mkdir -p "$demo/project"

cat > "$demo/overlay.yml" <<'EOF'
memory:
  backend: off
autolearn:
  enabled: false
startup:
  quiet: true
  checkUpdate: false
  setupWizard: false
composer:
  predictions: false
tools:
  approvalMode: always-ask
bash:
  patterns: []
statusLine:
  leftSegments: [model, mode, path, git]
  rightSegments: [context_pct]
EOF

cat > "$demo/autoreview.json" <<EOF
{ "auditPath": "$demo/audit.jsonl" }
EOF

cat > "$demo/project/slug.py" <<'EOF'
import re


def slugify(title):
    slug = re.sub(r"[^a-z0-9]+", "-", title)
    return slug.strip("-")
EOF

cat > "$demo/project/test_slug.py" <<'EOF'
import unittest

from slug import slugify


class SlugifyTest(unittest.TestCase):
    def test_cases(self):
        cases = [
            ("plain", "hello world", "hello-world"),
            ("uppercase", "Hello World", "hello-world"),
            ("punctuation", "Ship it!", "ship-it"),
        ]
        for name, title, want in cases:
            with self.subTest(name):
                self.assertEqual(slugify(title), want)


if __name__ == "__main__":
    unittest.main()
EOF

printf '__pycache__/\n' > "$demo/project/.gitignore"

cd "$demo/project"
git init -q -b main
git config user.name demo
git config user.email demo@example.com
git add -A
git commit -qm "Add slugify"

cat > "$demo/run.sh" <<EOF
#!/bin/sh
cd "$demo/project"
export OMP_AUTOREVIEW_CONFIG="$demo/autoreview.json"
exec omp --config "$demo/overlay.yml" --no-session \
	--no-rules --no-skills --no-context-files --only-mcp=none --no-extensions --no-title \
	--tools read,bash,edit -e "$repo/src/index.ts"
EOF
chmod +x "$demo/run.sh"
