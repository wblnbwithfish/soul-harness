/** Public reasons for the reference policy only. No caller text or raw errors. */
export const reasons = Object.freeze({
  below: '最相关的一段仍低于相似度下限。',
  competing: '有多个接近的候选，不能可靠区分。',
  negation: '两句话对同一动作的否定不同。',
  retrieved: '符合相似度和分差要求。',
  'role-match': '人物和动作方向一致，候选分数达标。',
  'state-match': '话题和事件状态一致，排除了相反的描述。',
  direction: '参与人或动作方向不符。',
  opposite: '事件结果或状态冲突。',
  amount: '两句话给出的金额不同。',
  object: '物品的量词不相符。',
  uncertain: '缺少足够信息来区分这段关系。',
  different: '涉及的动作不同，无法确认相同的关系。',
});
