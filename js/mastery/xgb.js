export function loadXgb(json, features = []) {
    const learner = json?.learner;
    const trees = learner?.gradient_booster?.model?.trees;
    if (!Array.isArray(trees) || !trees.length)
        throw new Error('Not an XGBoost JSON model');
    const objective = learner.objective?.name || 'reg:squarederror';
    const logistic = objective === 'binary:logistic';
    const raw = parseFloat(String(learner.learner_model_param?.base_score ?? '0.5').replace(/[[\]]/g, ''));
    const baseMargin = logistic ? Math.log(raw / (1 - raw)) : raw;
    return { trees, baseMargin, logistic, features: features.length ? features : (learner.feature_names || []) };
}
export function margin(m, x) {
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
export function predict(m, x) {
    const z = margin(m, x);
    return m.logistic ? 1 / (1 + Math.exp(-z)) : z;
}
