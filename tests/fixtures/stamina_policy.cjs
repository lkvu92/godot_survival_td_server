// Explicit dependency fixture, not a production configuration fallback.
module.exports = () => ({config_version:1,snapshot:{system:{
 stamina_max:30,stamina_storage_max:200,stamina_purchase_amount:15,
 stamina_purchase_prices:[30,40,50,60,70],stamina_regen_interval_sec:300,
 stamina_regen_amount:1,stamina_ad_reward:15
}}});
