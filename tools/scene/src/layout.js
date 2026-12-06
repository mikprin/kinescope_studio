// Граф (смысл) → модель платы (координаты в мм) через ELK.
import ELK from "elkjs/lib/elk.bundled.js";

const elk = new ELK();

/**
 * spec.graph: { direction, spacing, layer_gap, nodes: [{id,label,sub,w,h,pkg,accent,layer}], edges: [{from,to,label,lanes,kind}] }
 * Возвращает модель: { board, parts, traces, labels }.
 */
export async function layoutGraph(g) {
  const lanesGap = .9;
  const root = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": g.direction ?? "UP",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": String(g.spacing ?? 10),
      "elk.layered.spacing.nodeNodeBetweenLayers": String(g.layer_gap ?? 16),
      "elk.layered.spacing.edgeNodeBetweenLayers": "4",
      "elk.spacing.edgeEdge": "3",
      "elk.spacing.edgeNode": "4",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.padding": "[top=8,left=8,bottom=8,right=8]",
    },
    children: g.nodes.map((n) => ({
      id: n.id, width: n.w ?? 24, height: n.h ?? 14,
      layoutOptions: n.layer != null ? { "elk.layered.layering.layerChoiceConstraint": String(n.layer) } : {},
    })),
    edges: g.edges.map((e, i) => ({ id: e.id ?? `e${i}`, sources: [e.from], targets: [e.to] })),
  };
  const r = await elk.layout(root);
  const byId = Object.fromEntries(r.children.map((c) => [c.id, c]));
  const parts = g.nodes.map((n) => {
    const c = byId[n.id];
    return { id: n.id, pkg: n.pkg ?? "bga", x: c.x + c.width / 2, y: c.y + c.height / 2, w: c.width, h: c.height,
      mark: n.mark, label: n.label, sub: n.sub, accent: !!n.accent, group: n.group };
  });
  const traces = r.edges.flatMap((e, i) => {
    const src = g.edges[i];
    const s = e.sections?.[0];
    if (!s) return [];
    const pts = [[s.startPoint.x, s.startPoint.y], ...(s.bendPoints ?? []).map((b) => [b.x, b.y]), [s.endPoint.x, s.endPoint.y]];
    return [{ id: src.id ?? `e${i}`, pts, lanes: src.lanes ?? 1, gap: lanesGap, kind: src.kind ?? "main", label: src.label, group: src.group ?? src.id ?? `e${i}`, from: src.from, to: src.to }];
  });
  return { board: { w: r.width, h: r.height, form: "plain" }, parts, traces, labels: [] };
}
