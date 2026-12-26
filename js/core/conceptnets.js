// Built-in concept networks. Each node: layer, prerequisites, the core idea, materials, and a question with a clue ladder.
const yt = (q) => ({ type: 'video', title: `YouTube: ${q}`, url: 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) });
const lc = (slug, title) => ({ type: 'problem', title: `LeetCode: ${title}`, url: `https://leetcode.com/problems/${slug}/` });
const cses = (id, title) => ({ type: 'problem', title: `CSES: ${title}`, url: `https://cses.fi/problemset/task/${id}` });
const cpa = (path, title) => ({ type: 'article', title: `cp-algorithms: ${title}`, url: `https://cp-algorithms.com/${path}` });
const vis = (path, title) => ({ type: 'visual', title: `VisuAlgo: ${title}`, url: `https://visualgo.net/en/${path}` });

export const NETS = {
  arrays: {
    title: 'Arrays', nodes: {
      basics: { label: 'Array basics', layer: 0, prereq: [], idea: 'Contiguous memory: O(1) access by index, O(n) insert in the middle.', materials: [yt('arrays data structure explained'), lc('move-zeroes', 'Move Zeroes')],
        q: { text: 'Why is reading a[i] O(1) but inserting at the front O(n)?', clues: ['Think about how the address of a[i] is computed.', 'What happens to every existing element when you insert at index 0?'], keys: ['address', 'base', 'shift', 'move'] } },
      sorting: { label: 'Sorting', layer: 1, prereq: ['basics'], idea: 'Sorted order turns many questions into neighbour or binary-search questions. O(n log n).', materials: [vis('sorting', 'Sorting'), lc('sort-colors', 'Sort Colors'), lc('merge-intervals', 'Merge Intervals'), cses(1084, 'Apartments')],
        q: { text: 'Merge intervals: why must you sort by start time first?', clues: ['After sorting, where can an interval overlap with the previous ones?', 'Only the last merged interval can overlap the next one.'], keys: ['start', 'adjacent', 'previous', 'last', 'overlap'] } },
      hashing: { label: 'Hashing', layer: 1, prereq: ['basics'], idea: 'A hash map answers "have I seen x?" in O(1) average, trading memory for time.', materials: [lc('two-sum', 'Two Sum'), lc('group-anagrams', 'Group Anagrams'), cses(1640, 'Sum of Two Values')],
        q: { text: 'In Two Sum, what exactly do you store in the hash map, and why does one pass suffice?', clues: ['For each x you need target − x.', 'Store values already seen with their index; check the complement before inserting x.'], keys: ['complement', 'target', 'seen', 'index'] } },
      prefix: { label: 'Prefix sums', layer: 1, prereq: ['basics'], idea: 'P[i] = a[0] + … + a[i−1]; any range sum is P[r+1] − P[l] in O(1).', materials: [cpa('data_structures/prefix_sum.html', 'Prefix sums'), lc('range-sum-query-immutable', 'Range Sum Query'), cses(1646, 'Static Range Sum Queries')],
        q: { text: 'How do prefix sums turn "count subarrays with sum k" into a hash-map problem?', clues: ['sum(l..r) = P[r] − P[l−1].', 'You need earlier prefixes equal to P[r] − k.'], keys: ['prefix', 'minus', 'k', 'count', 'map', 'earlier'] } },
      twoptr: { label: 'Two pointers', layer: 2, prereq: ['sorting'], idea: 'Move two indices monotonically so each element is visited once: O(n) instead of O(n²).', materials: [yt('two pointers technique'), lc('container-with-most-water', 'Container With Most Water'), lc('3sum', '3Sum'), cses(1090, 'Ferris Wheel')],
        q: { text: 'Container With Most Water: why is it safe to move the pointer at the shorter line?', clues: ['Area is limited by the shorter line.', 'Moving the taller line can only shrink the width without raising the limit.'], keys: ['shorter', 'height', 'width', 'limit', 'cannot'] } },
      window: { label: 'Sliding window', layer: 2, prereq: ['twoptr', 'hashing'], idea: 'Grow the right end, shrink the left end while the window breaks the rule. Each index enters and leaves once.', materials: [yt('sliding window technique'), lc('longest-substring-without-repeating-characters', 'Longest Substring Without Repeating'), lc('minimum-window-substring', 'Minimum Window Substring'), cses(1141, 'Playlist')],
        q: { text: 'Why is a variable-size sliding window O(n) even though it has a loop inside a loop?', clues: ['Count how many times the left pointer can move in total.', 'Each pointer only moves forward, at most n times.'], keys: ['each', 'once', 'forward', 'total', 'left', '2n'] } },
      binsearch: { label: 'Binary search', layer: 2, prereq: ['sorting'], idea: 'Halve a monotone search space each step: O(log n). Works on answers, not only arrays.', materials: [cpa('num_methods/binary_search.html', 'Binary search'), lc('binary-search', 'Binary Search'), lc('koko-eating-bananas', 'Koko Eating Bananas')],
        q: { text: 'What property must a yes/no check have before you can binary-search on the answer?', clues: ['Imagine the answers for x = 1, 2, 3, … in a row.', 'They must switch from no to yes once and never switch back.'], keys: ['monotone', 'monotonic', 'once', 'switch', 'sorted'] } },
      kadane: { label: "Kadane's algorithm", layer: 2, prereq: ['prefix'], idea: 'Best subarray ending here = max(a[i], best ending at i−1 + a[i]).', materials: [lc('maximum-subarray', 'Maximum Subarray'), cses(1643, 'Maximum Subarray Sum'), yt('kadane algorithm')],
        q: { text: "In Kadane's algorithm, when do you throw away the running sum?", clues: ['Would a negative running sum ever help the next element?', 'Restart when the running sum drops below zero.'], keys: ['negative', 'below zero', 'restart', 'reset'] } },
      monostack: { label: 'Monotonic stack', layer: 3, prereq: ['twoptr'], idea: 'Keep a stack in sorted order; each pop answers "next greater/smaller" for that element.', materials: [lc('daily-temperatures', 'Daily Temperatures'), lc('next-greater-element-i', 'Next Greater Element'), lc('trapping-rain-water', 'Trapping Rain Water')],
        q: { text: 'Daily Temperatures: when an element is popped, what has the current element just told you about it?', clues: ['The stack holds days still waiting for a warmer day.', 'The current day is the first warmer day for everything it pops.'], keys: ['first', 'warmer', 'greater', 'next', 'answer'] } },
      diff: { label: 'Difference array', layer: 3, prereq: ['prefix'], idea: 'Add v to a[l..r] by d[l] += v, d[r+1] −= v; one prefix sum rebuilds the array.', materials: [lc('corporate-flight-bookings', 'Corporate Flight Bookings'), lc('car-pooling', 'Car Pooling')],
        q: { text: 'Why does a difference array make k range updates cost O(k + n) instead of O(k·n)?', clues: ['Each update touches only two cells.', 'One prefix sum at the end spreads all updates.'], keys: ['two', 'cells', 'prefix', 'end', 'once'] } },
    },
  },
  graphs: {
    title: 'Graphs', nodes: {
      repr: { label: 'Representation', layer: 0, prereq: [], idea: 'Adjacency list: O(V + E) memory. Matrix: O(V²) but O(1) edge test.', materials: [vis('graphds', 'Graph structures')], q: { text: 'When is an adjacency matrix better than a list?', clues: ['Compare memory for sparse and dense graphs.', 'Dense graphs, or when you need instant "is there an edge?"'], keys: ['dense', 'constant', 'edge test', 'o(1)'] } },
      bfs: { label: 'BFS', layer: 1, prereq: ['repr'], idea: 'A queue explores in rings of distance: shortest paths when all edges cost 1.', materials: [vis('dfsbfs', 'BFS/DFS'), cpa('graph/breadth-first-search.html', 'BFS')], q: { text: 'Why does BFS find shortest paths only when every edge has the same weight?', clues: ['BFS visits nodes in order of number of edges.', 'With weights, fewer edges can cost more.'], keys: ['edges', 'number', 'equal', 'weight', 'fewer'] } },
      dfs: { label: 'DFS', layer: 1, prereq: ['repr'], idea: 'Go deep, back up. Finds components, cycles, and orderings.', materials: [cpa('graph/depth-first-search.html', 'DFS')], q: { text: 'How does DFS detect a cycle in a directed graph?', clues: ['Track three states: unvisited, on the current path, finished.', 'An edge to a node on the current path is a cycle.'], keys: ['stack', 'path', 'gray', 'back edge', 'in progress'] } },
      topo: { label: 'Topological sort', layer: 2, prereq: ['dfs', 'bfs'], idea: 'Order tasks so every dependency comes first; exists only if there is no cycle.', materials: [cpa('graph/topological-sort.html', 'Topological sort')], q: { text: "In Kahn's algorithm, what does it mean if nodes remain unprocessed at the end?", clues: ['Which nodes never reach in-degree zero?', 'They lie on a cycle.'], keys: ['cycle'] } },
      dsu: { label: 'Disjoint set union', layer: 2, prereq: ['repr'], idea: 'Union and find in near O(1) with path compression and union by size.', materials: [cpa('data_structures/disjoint_set_union.html', 'DSU')], q: { text: 'What does path compression change, and why does it speed up later finds?', clues: ['Where do nodes point after a find?', 'Straight to the root, so the tree becomes flat.'], keys: ['root', 'flat', 'directly', 'point'] } },
      dijkstra: { label: 'Dijkstra', layer: 3, prereq: ['bfs'], idea: 'Always settle the closest unsettled node; needs non-negative weights.', materials: [cpa('graph/dijkstra.html', 'Dijkstra'), vis('sssp', 'Shortest paths')], q: { text: 'Why does Dijkstra fail with negative edge weights?', clues: ['A settled node is assumed final.', 'A negative edge found later could make it cheaper.'], keys: ['negative', 'settled', 'final', 'later', 'cheaper'] } },
      mst: { label: 'Minimum spanning tree', layer: 3, prereq: ['dsu'], idea: "Kruskal: add cheapest edges that don't form a cycle (DSU checks).", materials: [cpa('graph/mst_kruskal.html', 'Kruskal')], q: { text: 'Why is the cheapest edge across any cut always safe to add?', clues: ['Take any MST without that edge and add it.', 'Swap out the more expensive edge on the cycle it creates.'], keys: ['cut', 'swap', 'cycle', 'cheaper', 'exchange'] } },
    },
  },
  dp: {
    title: 'Dynamic programming', nodes: {
      recursion: { label: 'Recursion', layer: 0, prereq: [], idea: 'Solve a problem through smaller copies of itself, down to a base case.', materials: [yt('recursion explained visually')], q: { text: 'What two things must every recursive function have?', clues: ['One stops it.', 'One makes progress toward stopping.'], keys: ['base', 'smaller', 'progress'] } },
      memo: { label: 'Memoisation', layer: 1, prereq: ['recursion'], idea: 'Store each subproblem answer the first time; repeated calls become O(1).', materials: [yt('memoization fibonacci')], q: { text: 'How many distinct subproblems does Fibonacci(n) have, and how many calls does naive recursion make?', clues: ['List the arguments that can ever appear.', 'n + 1 distinct, but calls grow like 1.6ⁿ.'], keys: ['n', 'exponential', 'distinct', 'repeat'] } },
      dp1d: { label: '1D DP', layer: 2, prereq: ['memo'], idea: 'dp[i] from a few earlier states, filled left to right.', materials: [{ type: 'problem', title: 'AtCoder DP A: Frog 1', url: 'https://atcoder.jp/contests/dp/tasks/dp_a' }, lc('climbing-stairs', 'Climbing Stairs'), lc('house-robber', 'House Robber')], q: { text: 'House Robber: what is the state, and what are the two choices at each house?', clues: ['dp[i] = best money from the first i houses.', 'Rob house i (then skip i−1) or skip it.'], keys: ['rob', 'skip', 'max', 'previous'] } },
      knapsack: { label: 'Knapsack', layer: 3, prereq: ['dp1d'], idea: 'dp[w] = best value with capacity w; iterate weights downward for 0/1 items.', materials: [{ type: 'problem', title: 'AtCoder DP D: Knapsack 1', url: 'https://atcoder.jp/contests/dp/tasks/dp_d' }], q: { text: 'Why must the capacity loop run downward in 0/1 knapsack with a 1D array?', clues: ['What happens if dp[w − wt] was already updated this round?', 'Upward would use the same item twice.'], keys: ['twice', 'same item', 'reuse', 'downward', 'already'] } },
      grid: { label: 'Grid DP', layer: 3, prereq: ['dp1d'], idea: 'dp[i][j] from top and left neighbours.', materials: [lc('unique-paths', 'Unique Paths'), lc('minimum-path-sum', 'Minimum Path Sum')], q: { text: 'Unique Paths: why does dp[i][j] = dp[i−1][j] + dp[i][j−1]?', clues: ['From where can you arrive at a cell?', 'Only from above or from the left, and those sets of paths do not overlap.'], keys: ['above', 'left', 'from', 'sum'] } },
      lis: { label: 'LIS', layer: 4, prereq: ['dp1d', 'binsearch'], idea: 'O(n log n): keep the smallest possible tail for each length, binary-search the slot.', materials: [lc('longest-increasing-subsequence', 'Longest Increasing Subsequence'), cpa('sequences/longest_increasing_subsequence.html', 'LIS')], q: { text: 'In the O(n log n) LIS method, why keep the smallest tail for each length?', clues: ['Which tail gives the most room for future elements?', 'A smaller tail can be extended by more numbers.'], keys: ['smaller', 'extend', 'room', 'more'] } },
    },
  },
};
NETS.dp.nodes.binsearch = { ...NETS.arrays.nodes.binsearch, layer: 3, prereq: [] };

// The concept node a phrase refers to, e.g. "sliding window" -> arrays/window.
export function findNode(text) {
  const s = String(text).toLowerCase().replace(/['’]s\b/g, '').trim();
  if (!s) return null;
  for (const [net, def] of Object.entries(NETS)) {
    for (const [id, n] of Object.entries(def.nodes)) {
      const label = n.label.toLowerCase().replace(/['’]s\b/g, '');
      if (s === label || s === id || (s.length > 3 && (label.includes(s) || s.includes(label)))) return { net, id, label: n.label };
    }
  }
  return null;
}

export function findNet(text) {
  const s = String(text).toLowerCase();
  if (/\barray|two pointer|sliding window|prefix|kadane|hashing/.test(s)) return 'arrays';
  if (/\bgraph|bfs|dfs|dijkstra|topolog|spanning|union find|dsu/.test(s)) return 'graphs';
  if (/dynamic programming|\bdp\b|memo|knapsack|recursion/.test(s)) return 'dp';
  return null;
}

export const NET_PROMPT = `Design a concept network for learning a topic. Reply with ONE JSON object only:
{"title": string, "nodes": {"id": {"label": string, "layer": 0-4 (0 = fundamentals), "prereq": [ids], "idea": "one-sentence core idea",
 "materials": [{"type": "video|article|problem|book", "title": string, "query": "search phrase to find it"}],
 "q": {"text": "a tough conceptual question", "clues": ["gentle clue", "stronger clue"], "keys": ["3-6 keywords a correct answer contains"]}}}}
Use 6 to 10 nodes, ids in lowercase without spaces, and prerequisites only to lower layers.`;

export function validateNet(raw) {
  if (!raw?.nodes || typeof raw.nodes !== 'object') throw new Error('No nodes');
  const nodes = {};
  for (const [id, n] of Object.entries(raw.nodes).slice(0, 14)) {
    const key = String(id).toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);
    if (!key || !n?.label) continue;
    nodes[key] = {
      label: String(n.label).slice(0, 40), layer: Math.max(0, Math.min(4, Math.round(+n.layer || 0))), prereq: (n.prereq || []).map(String),
      idea: String(n.idea || '').slice(0, 220),
      materials: (n.materials || []).slice(0, 5).map((m) => ({ type: String(m.type || 'article'), title: String(m.title || m.query || '').slice(0, 90), url: (m.type === 'video' ? 'https://www.youtube.com/results?search_query=' : 'https://www.google.com/search?q=') + encodeURIComponent(m.query || m.title || '') })),
      q: n.q?.text ? { text: String(n.q.text).slice(0, 300), clues: (n.q.clues || []).slice(0, 3).map(String), keys: (n.q.keys || []).slice(0, 8).map((k) => String(k).toLowerCase()) } : null,
    };
  }
  for (const n of Object.values(nodes)) n.prereq = n.prereq.filter((p) => nodes[p] && nodes[p].layer < n.layer);
  if (Object.keys(nodes).length < 3) throw new Error('Too few nodes');
  return { title: String(raw.title || 'Concept network').slice(0, 60), nodes };
}

// Offline grading: share of key ideas present in the answer (with loose stemming).
export function gradeAnswer(answer, keys = []) {
  const a = String(answer).toLowerCase();
  if (!keys.length) return a.trim().split(/\s+/).length >= 6 ? 0.5 : 0;
  const hit = keys.filter((k) => a.includes(k) || (k.length > 5 && a.includes(k.slice(0, k.length - 2)))).length;
  return hit / Math.min(keys.length, 3) >= 1 ? 1 : hit >= 1 ? 0.5 : 0;
}
