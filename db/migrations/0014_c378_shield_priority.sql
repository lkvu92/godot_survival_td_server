-- C378 1.1.0. Patch existing skill tiers only. Empty databases use init_data.
-- Publish the catalog after migration. Historical release blobs stay immutable.
BEGIN;
DO $migration$
DECLARE
  changes constant jsonb := $data$
{
  "blizzard": {
    "extra": {
      "vi": "Đóng băng không thể kháng.",
      "en": "Freeze cannot be resisted."
    }
  },
  "archer_ice_spike": {
    "extra": {
      "vi": "Đóng băng không thể kháng.",
      "en": "Freeze cannot be resisted."
    }
  },
  "hero_3_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_3_skill_2": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    }
  },
  "hero_3_skill_3": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_2_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_2_skill_2": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    }
  },
  "hero_2_skill_3": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Tên trúng khiên quái sẽ dừng và không phân tách tiếp.",
      "en": "Arrows stop at enemy shields without splitting further.",
      "zh": "箭矢命中护盾后停止分裂。"
    }
  },
  "hero_2_skill_4": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Thần Tiễn và thiên thạch đều xuyên khiên quái.",
      "en": "The solar arrow and meteors bypass enemy shields.",
      "zh": "神箭与陨石无视敌方护盾。"
    }
  },
  "hero_4_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_4_skill_2": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_4_skill_4": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Lốc độc và kim độc đều xuyên khiên quái.",
      "en": "The vortex and poison needles bypass enemy shields.",
      "zh": "毒风与毒针无视敌方护盾。"
    }
  },
  "hero_1_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_1_skill_2": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    }
  },
  "hero_1_skill_3": {
    "pierce_policy": "unblockable",
    "policy_note": {
      "vi": "Khiên quái không đổi mục tiêu liên kết. Đóng băng khi kính vỡ không thể kháng.",
      "en": "Shields cannot redirect the tether. Shatter freeze cannot be resisted."
    },
    "effect_policies": {
      "shatter_freeze_duration": {
        "resistance_policy": "unresistable",
        "chance": 1
      }
    }
  },
  "hero_5_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_5_skill_2": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    },
    "policy_note": {
      "vi": "Choáng khi sen nở không thể kháng. Choáng từ sóng vẫn có thể kháng.",
      "en": "Bloom stun cannot be resisted. Wave stuns can be resisted."
    },
    "effect_policies": {
      "impact_stun_duration": {
        "resistance_policy": "unresistable",
        "chance": 1
      }
    }
  },
  "hero_5_skill_3": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    }
  },
  "hero_5_skill_4": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chỉ chặn từng quyền chạm khiên.",
      "en": "A shield stops only punches that hit it.",
      "zh": "护盾仅拦截命中的拳击。"
    },
    "policy_note": {
      "vi": "Choáng ở quyền thứ 4 và 20 không thể kháng.",
      "en": "Stuns on punches 4 and 20 cannot be resisted."
    },
    "effect_policies": {
      "mark_first_stun": {
        "resistance_policy": "unresistable",
        "chance": 1
      },
      "mark_last_stun": {
        "resistance_policy": "unresistable",
        "chance": 1
      }
    }
  },
  "skill_talisman_16": {
    "extra": {
      "vi": "Đóng băng không thể kháng.",
      "en": "Đóng băng không thể kháng."
    }
  },
  "skill_talisman_20": {
    "extra": {
      "vi": "Choáng không thể kháng.",
      "en": "Choáng không thể kháng."
    }
  },
  "skill_talisman_25": {
    "extra": {
      "vi": "Choáng không thể kháng.",
      "en": "Choáng không thể kháng."
    }
  },
  "skill_talisman_27": {
    "extra": {
      "vi": "Định trụ không thể kháng.",
      "en": "Định trụ không thể kháng."
    }
  },
  "hero_6_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Đòn trúng khiên quái sẽ không nảy tiếp.",
      "en": "Hits on enemy shields do not bounce further.",
      "zh": "命中护盾后不再弹射。"
    }
  },
  "hero_6_skill_3": {
    "policy_note": {
      "vi": "Choáng khi ba trận hợp nhất không thể kháng.",
      "en": "Triple-field burst stun cannot be resisted."
    },
    "effect_policies": {
      "union_stun": {
        "resistance_policy": "unresistable",
        "chance": 1
      }
    },
    "union": {
      "1": {
        "union_cd": 10,
        "union_radius": 180,
        "union_damage_pct": 150.0,
        "union_pull": 60,
        "union_stun": 0.5
      },
      "2": {
        "union_cd": 10,
        "union_radius": 195,
        "union_damage_pct": 187.5,
        "union_pull": 70,
        "union_stun": 0.625
      },
      "3": {
        "union_cd": 10,
        "union_radius": 210,
        "union_damage_pct": 225.0,
        "union_pull": 80,
        "union_stun": 0.75
      },
      "4": {
        "union_cd": 10,
        "union_radius": 225,
        "union_damage_pct": 262.5,
        "union_pull": 90,
        "union_stun": 0.875
      },
      "5": {
        "union_cd": 10,
        "union_radius": 240,
        "union_damage_pct": 300.0,
        "union_pull": 100,
        "union_stun": 1.0
      }
    }
  },
  "hero_7_skill_4": {
    "policy_note": {
      "vi": "Choáng từ địa chấn của Thần Tướng không thể kháng.",
      "en": "General quake stun cannot be resisted."
    },
    "effect_policies": {
      "quake_stun": {
        "resistance_policy": "unresistable",
        "chance": 1
      }
    }
  },
  "hero_8_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Đòn trúng khiên quái sẽ không nảy tiếp.",
      "en": "Hits on enemy shields do not bounce further.",
      "zh": "命中护盾后不再弹射。"
    }
  },
  "hero_8_skill_2": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn chiêu này.",
      "en": "This skill bypasses enemy shields.",
      "zh": "此技能无视敌方护盾。"
    }
  },
  "hero_8_skill_3": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn chiêu này.",
      "en": "This skill bypasses enemy shields.",
      "zh": "此技能无视敌方护盾。"
    }
  },
  "hero_8_skill_4": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn chiêu này.",
      "en": "This skill bypasses enemy shields.",
      "zh": "此技能无视敌方护盾。"
    }
  },
  "hero_9_skill_1": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chặn từng đòn chạm khiên.",
      "en": "Enemy shields stop each intercepted strike.",
      "zh": "敌方护盾可拦截单次攻击。"
    }
  },
  "hero_9_skill_2": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    }
  },
  "hero_9_skill_3": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Cả năm Hỏa Long khi đủ ấn đều xuyên khiên quái.",
      "en": "All five dragons triggered by seals bypass enemy shields.",
      "zh": "满印触发的五条火龙均无视敌方护盾。"
    }
  },
  "hero_9_skill_4": {
    "pierce_policy": "unblockable",
    "policy_note": {
      "vi": "Hỏa Long xuyên qua khiên chặn đòn của quái.",
      "en": "Fire Dragons bypass projectile shields."
    }
  },
  "hero_10_skill_1": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Thủy nhận trúng mục tiêu đầu tiên dù khiên bật hay tắt.",
      "en": "The crescent hits the first target regardless of shield state.",
      "zh": "水刃始终命中首个目标。"
    }
  },
  "hero_10_skill_2": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    }
  },
  "hero_10_skill_3": {
    "pierce_policy": "unblockable",
    "shield_note": {
      "vi": "Khiên quái không chặn sát thương vùng.",
      "en": "Area damage bypasses enemy shields.",
      "zh": "范围伤害无视敌方护盾。"
    }
  },
  "hero_10_skill_4": {
    "pierce_policy": "normal",
    "shield_note": {
      "vi": "Khiên quái chỉ chặn từng tia chạm khiên.",
      "en": "A shield stops only rays that hit it.",
      "zh": "护盾仅拦截命中的射线。"
    }
  }
}
$data$;
  skill record;
  spec jsonb;
  tier jsonb;
  tiers jsonb;
  note jsonb;
  txt text;
  ui text;
  old_vi constant text := 'Khiên chặn đòn có thể đổi mục tiêu chính. Đóng băng khi kính vỡ không thể kháng.';
  old_en constant text := 'Shields can intercept the tether. Shatter freeze cannot be resisted.';
BEGIN
  FOR skill IN SELECT * FROM public.game_skills WHERE changes ? id FOR UPDATE LOOP
    spec := changes->skill.id;
    tiers := '[]';
    txt := trim(replace(coalesce(skill.description,''),old_vi,''));
    ui := trim(replace(coalesce(skill.metadata->>'ui_description',''),old_vi,''));
    FOR tier IN SELECT value FROM jsonb_array_elements(skill.levels) WITH ORDINALITY AS t(value,n) ORDER BY n LOOP
      IF NOT tier ? 'effect_policies' AND spec ? 'effect_policies' THEN
        tier := tier || jsonb_build_object('effect_policies',spec->'effect_policies');
      END IF;
      IF spec ? 'union' THEN
        tier := jsonb_set(tier,'{stats}',coalesce(spec->'union'->(tier->>'level'),'{}') || tier->'stats');
      END IF;
      IF skill.id IN ('blizzard','archer_ice_spike','hero_5_skill_2') THEN
        tier := jsonb_set(tier,'{effects}',(SELECT jsonb_agg(CASE WHEN e->>'id' IN ('freeze','holy_stun')
          THEN '{"chance":1,"resistance_policy":"unresistable"}'::jsonb || e ELSE e END ORDER BY n)
          FROM jsonb_array_elements(tier->'effects') WITH ORDINALITY a(e,n)));
      ELSIF skill.id IN ('skill_talisman_16','skill_talisman_27') THEN
        tier := jsonb_set(tier,'{cast_config,control_policy}','{"chance":1,"resistance_policy":"unresistable"}');
      ELSIF skill.id IN ('skill_talisman_20','skill_talisman_25') THEN
        tier := jsonb_set(tier,'{cast_config,effect_bindings}',(SELECT jsonb_agg(CASE WHEN e->>'id'='stun'
          THEN e || '{"resistance_policy":"unresistable"}' ELSE e END ORDER BY n)
          FROM jsonb_array_elements(tier#>'{cast_config,effect_bindings}') WITH ORDINALITY a(e,n)));
      END IF;
      IF spec ? 'pierce_policy' THEN
        tier := tier || jsonb_build_object('pierce_policy',spec->'pierce_policy');
      END IF;
      IF spec ? 'shield_note' THEN
        tier := tier || jsonb_build_object('shield_note',spec->'shield_note');
      END IF;
      IF spec ? 'policy_note' AND (NOT tier ? 'policy_note' OR skill.id IN ('hero_1_skill_3','hero_9_skill_4')) THEN
        tier := tier || jsonb_build_object('policy_note',spec->'policy_note');
      END IF;
      IF tier IS NULL THEN RAISE EXCEPTION 'Missing C378 effects for %',skill.id; END IF;
      tier := tier || jsonb_build_object(
        'ui_description_rows',coalesce(tier->'ui_description_rows','[]') - old_vi,
        'description_rows',coalesce(tier->'description_rows','[]') - old_en);
      FOR note IN SELECT value FROM jsonb_each(spec) WHERE key IN ('policy_note','shield_note','extra') ORDER BY key LOOP
        IF note=spec->'policy_note' AND note<>tier->'policy_note' THEN CONTINUE; END IF;
        IF NOT (tier->'ui_description_rows' ? (note->>'vi')) THEN
          tier := jsonb_set(tier,'{ui_description_rows}',tier->'ui_description_rows' || jsonb_build_array(note->>'vi'));
        END IF;
        IF NOT (tier->'description_rows' ? (note->>'en')) THEN
          tier := jsonb_set(tier,'{description_rows}',tier->'description_rows' || jsonb_build_array(note->>'en'));
        END IF;
        IF strpos(ui,note->>'vi')=0 THEN ui := trim(ui||' '||(note->>'vi')); END IF;
        IF skill.id IN ('blizzard','archer_ice_spike') THEN
          IF strpos(txt,note->>'en')=0 THEN txt := trim(txt||' '||(note->>'en')); END IF;
        ELSIF strpos(txt,note->>'vi')=0 THEN txt := trim(txt||' '||(note->>'vi')); END IF;
      END LOOP;
      tiers := tiers || jsonb_build_array(tier);
    END LOOP;
    IF jsonb_array_length(tiers)<>5 THEN RAISE EXCEPTION 'Expected 5 tiers for %',skill.id; END IF;
    UPDATE public.game_skills SET levels=tiers, description=txt,
      metadata=jsonb_set(coalesce(metadata,'{}'),'{ui_description}',to_jsonb(ui)),updated_at=now()
    WHERE id=skill.id AND (levels IS DISTINCT FROM tiers OR description IS DISTINCT FROM txt OR metadata->>'ui_description' IS DISTINCT FROM ui);
  END LOOP;
END $migration$;
COMMIT;
