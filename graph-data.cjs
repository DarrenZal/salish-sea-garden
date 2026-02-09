// Graph data generator - reads vault files and DB to produce D3-compatible JSON
// Run: node /root/octo-quartz/graph-data.js > /root/octo-quartz/quartz/static/graph-data.json

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const VAULT_DIR = "/root/.openclaw/workspace/vault";
const EXCLUDED_FOLDERS = ["People"]; // Privacy

const TYPE_COLORS = {
  Concept: "#6366f1",
  Location: "#10b981",
  Organization: "#f59e0b",
  Project: "#ec4899",
  Practice: "#8b5cf6",
  Pattern: "#14b8a6",
  Protocol: "#f97316",
  CaseStudy: "#06b6d4",
  Playbook: "#84cc16",
  Claim: "#ef4444",
  Evidence: "#64748b",
  Question: "#a855f7",
  Bioregion: "#10b981",
};

function getTypeFromFolder(folder) {
  const map = {
    Bioregions: "Location",
    CaseStudies: "CaseStudy",
    Claims: "Claim",
    Concepts: "Concept",
    Evidence: "Evidence",
    Organizations: "Organization",
    Patterns: "Pattern",
    Playbooks: "Playbook",
    Practices: "Practice",
    Projects: "Project",
    Protocols: "Protocol",
    Questions: "Question",
  };
  return map[folder] || folder;
}

function extractWikilinks(content) {
  const links = [];
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    links.push(match[1].trim());
  }
  return links;
}

function extractFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const fm = {};
  match[1].split("\n").forEach(function(line) {
    const kv = line.match(/^([^:]+):\s*(.+)/);
    if (kv) fm[kv[1].trim()] = kv[2].trim().replace(/^["']|["']$/g, "");
  });
  return fm;
}

// Scan vault
const nodes = [];
const nodeMap = {};
const links = [];
const linkSet = new Set();

const folders = fs.readdirSync(VAULT_DIR).filter(function(f) {
  return fs.statSync(path.join(VAULT_DIR, f)).isDirectory() && !EXCLUDED_FOLDERS.includes(f);
});

folders.forEach(function(folder) {
  const folderPath = path.join(VAULT_DIR, folder);
  const files = fs.readdirSync(folderPath).filter(function(f) { return f.endsWith(".md"); });

  files.forEach(function(file) {
    const filePath = path.join(folderPath, file);
    const content = fs.readFileSync(filePath, "utf-8");
    const name = file.replace(/\.md$/, "");
    const type = getTypeFromFolder(folder);
    const id = folder + "/" + name;
    const fm = extractFrontmatter(content);

    // Extract description (first paragraph after frontmatter)
    var bodyText = content.replace(/^---[\s\S]*?---\n*/, "").trim();
    var desc = bodyText.split("\n\n")[0] || "";
    desc = desc.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, function(_, target, alias) {
      return alias || target.split("/").pop();
    });
    if (desc.length > 200) desc = desc.substring(0, 200) + "...";

    var node = {
      id: id,
      name: name,
      type: type,
      color: TYPE_COLORS[type] || "#999",
      description: desc,
      folder: folder,
      slug: folder + "/" + name.replace(/ /g, "-"),
    };
    nodes.push(node);
    nodeMap[id] = node;
    // Also index by name for wikilink resolution
    nodeMap[name] = node;
    nodeMap[folder + "/" + name] = node;

    // Extract wikilinks as edges
    var wikilinks = extractWikilinks(content);
    wikilinks.forEach(function(target) {
      // Skip People links
      if (target.startsWith("People/")) return;
      if (target.startsWith("Projects/BKC")) return;

      var targetNode = nodeMap[target] || nodeMap[target.split("/").pop()];
      // We'll resolve these after all nodes are loaded
    });
  });
});

// Second pass: extract links now that all nodes are indexed
folders.forEach(function(folder) {
  var folderPath = path.join(VAULT_DIR, folder);
  var files = fs.readdirSync(folderPath).filter(function(f) { return f.endsWith(".md"); });

  files.forEach(function(file) {
    var filePath = path.join(folderPath, file);
    var content = fs.readFileSync(filePath, "utf-8");
    var name = file.replace(/\.md$/, "");
    var sourceId = folder + "/" + name;

    var wikilinks = extractWikilinks(content);
    wikilinks.forEach(function(target) {
      if (target.startsWith("People/")) return;

      var targetName = target.split("/").pop();
      var targetNode = nodeMap[target] || nodeMap[targetName];
      if (targetNode && targetNode.id !== sourceId) {
        var linkKey = [sourceId, targetNode.id].sort().join("--");
        if (!linkSet.has(linkKey)) {
          linkSet.add(linkKey);
          links.push({
            source: sourceId,
            target: targetNode.id,
            type: "references",
          });
        }
      }
    });
  });
});

// Also add DB relationships (excluding Person entities)
try {
  var dbLinks = execSync(
    'docker exec regen-koi-postgres psql -U postgres -d octo_koi -t -A -F"|" -c "SELECT r.subject_uri, r.predicate, r.object_uri FROM entity_relationships r"'
  ).toString().trim().split("\n");

  // Build URI to node map
  var uriMap = {};
  var dbEntities = execSync(
    'docker exec regen-koi-postgres psql -U postgres -d octo_koi -t -A -F"|" -c "SELECT fuseki_uri, entity_text, entity_type FROM entity_registry"'
  ).toString().trim().split("\n");

  dbEntities.forEach(function(line) {
    var parts = line.split("|");
    if (parts.length >= 3 && parts[2] !== "Person") {
      var name = parts[1].trim();
      if (nodeMap[name]) {
        uriMap[parts[0].trim()] = nodeMap[name].id;
      }
    }
  });

  dbLinks.forEach(function(line) {
    var parts = line.split("|");
    if (parts.length >= 3) {
      var srcId = uriMap[parts[0].trim()];
      var tgtId = uriMap[parts[2].trim()];
      if (srcId && tgtId && srcId !== tgtId) {
        var linkKey = [srcId, tgtId].sort().join("--");
        if (!linkSet.has(linkKey)) {
          linkSet.add(linkKey);
          links.push({
            source: srcId,
            target: tgtId,
            type: parts[1].trim(),
          });
        }
      }
    }
  });
} catch (e) {
  // DB not available, vault links only
}

// Compute connection counts for sizing
var connectionCounts = {};
links.forEach(function(l) {
  connectionCounts[l.source] = (connectionCounts[l.source] || 0) + 1;
  connectionCounts[l.target] = (connectionCounts[l.target] || 0) + 1;
});
nodes.forEach(function(n) {
  n.connections = connectionCounts[n.id] || 0;
});

// Entity types present
var entityTypes = [];
var typeSet = {};
nodes.forEach(function(n) {
  if (!typeSet[n.type]) {
    typeSet[n.type] = true;
    entityTypes.push({ name: n.type, color: n.color });
  }
});

var output = {
  nodes: nodes,
  links: links,
  entity_types: entityTypes,
  statistics: {
    total_nodes: nodes.length,
    total_links: links.length,
    entity_type_counts: {},
  },
};

nodes.forEach(function(n) {
  output.statistics.entity_type_counts[n.type] =
    (output.statistics.entity_type_counts[n.type] || 0) + 1;
});

console.log(JSON.stringify(output, null, 2));
