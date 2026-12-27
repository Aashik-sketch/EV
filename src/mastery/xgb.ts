// Runs an XGBoost model (trained in Python, saved with booster.save_model("x.json")) in the browser.
// Only the parts EV needs: gbtree with binary:logistic or reg:squarederror. Prediction takes microseconds.
interface Tree { left_children: number[]; right_children: number[]; split_indices: number[]; split_conditions: number[]; default_left: (number | boolean)[] }
export interface XgbModel { trees: Tree[]; baseMargin: number; logistic: boolean; features: string[] }

export function loadXgb(json: any, features: string[] = []): XgbModel {
  const learner = json?.learner;
  const trees: Tree[] = learner?.gradient_booster?.model?.trees;
  if (!Array.isArray(trees) || !trees.length) throw new Error('Not an XGBoost JSON model');
  const objective: string = learner.objective?.name || 'reg:squarederror';
  const logistic = objective === 'binary:logistic';
  const raw = parseFloat(String(learner.learner_model_param?.base_score ?? '0.5').replace(/[[\]]/g, ''));
  const baseMargin = logistic ? Math.log(raw / (1 - raw)) : raw;
  return { trees, baseMargin, logistic, features: features.length ? features : (learner.feature_names || []) };
}

export function margin(m: XgbModel, x: number[]): number {
  let sum = m.baseMargin;
  for (const t of m.trees) {
    let i = 0;
    while (t.left_children[i] !== -1) {
      const v = x[t.split_indices[i]];
      // XGBoost compares in float32; doing the same keeps decisions identical at threshold values.
      const goLeft = v === undefined || Number.isNaN(v) ? !!t.default_left[i] : Math.fround(v) < Math.fround(t.split_conditions[i]);
      i = goLeft ? t.left_children[i] : t.right_children[i];
    }
    sum += t.split_conditions[i];
  }
  return sum;
}

export function predict(m: XgbModel, x: number[]): number {
  const z = margin(m, x);
  return m.logistic ? 1 / (1 + Math.exp(-z)) : z;
}
