#!/bin/bash
cd /root/octo-quartz

# Regenerate graph data from vault + DB
echo "Generating graph data..."
node graph-data.cjs > quartz/static/graph-data.json 2>/dev/null && echo "Graph data generated" || echo "Graph data generation failed (DB may be unavailable)"

# Build Quartz
npx quartz build 2>&1 | tail -5

# Inject chat widget into all HTML pages
for f in $(find public -name '*.html'); do
  if ! grep -q 'chat-widget.js' "$f"; then
    sed -i 's|</body>|<script src="/static/chat-widget.js" defer></script></body>|' "$f"
  fi
done
echo "Chat widget injected"
echo "Rebuild complete at $(date)"
