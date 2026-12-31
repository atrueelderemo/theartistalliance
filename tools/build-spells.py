#!/usr/bin/env python3
"""Builds public/spells.json from the open5e copy of the SRD 5.2 (CC-BY-4.0).
usage: build-spells.py <open5e-api/data/v2/wizards-of-the-coast/srd-2024> <out.json>
Fields: n name, l level, s school, t casting time, rt range text, r range in feet (null = no limit), m how it plays
(atk | save | auto | heal | fx | area | self), sh map shape, z size in feet, sv save, hf half on a save, dd dice, dt damage type(s),
k targets, up {slot level: dice}, uk {slot level: targets}, pl {character level: dice}, pk {character level: targets},
du duration, rd rounds, cc concentration, lv element left on the ground, c classes, cp components, d rules text, h at higher levels"""
import json, re, sys
src, out = sys.argv[1], sys.argv[2]
S = json.load(open(src + '/Spell.json')); O = json.load(open(src + '/SpellCastingOption.json'))
AB = {'strength': 'str', 'dexterity': 'dex', 'constitution': 'con', 'intelligence': 'int', 'wisdom': 'wis', 'charisma': 'cha'}
WORD = {'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5, 'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10}
LEAVE = {'Cloudkill': 'poison', 'Stinking Cloud': 'poison', 'Fog Cloud': 'smoke', 'Darkness': 'smoke', 'Sleet Storm': 'snow', 'Wall of Fire': 'fire', 'Incendiary Cloud': 'fire'}
# where the text's area isn't the first thing the spell does, or needs saying plainly
FIX = {'Vampiric Touch': dict(r=5), 'Glyph of Warding': dict(m='self', sh=None, dd='', sv=''), 'Disintegrate': dict(sh=None, z=0), 'Druidcraft': dict(m='self', sh=None), 'Elementalism': dict(m='self', sh=None),
 'Minor Illusion': dict(m='self', sh=None), 'Call Lightning': dict(sh='burst', z=5), 'Wall of Fire': dict(sh='burst', z=10), 'Magic Circle': dict(sh='burst', z=10), 'Chain Lightning': dict(k=4),
 'Spiritual Weapon': dict(m='atk', sv=''), 'Produce Flame': dict(m='atk', r=60), 'Flame Blade': dict(m='atk', r=5), 'Color Spray': dict(sh='cone', z=15), 'Meteor Swarm': dict(sh='burst', z=40),
 'Plant Growth': dict(sh='burst', z=100), 'Spike Growth': dict(m='area', dd=''), 'Symbol': dict(m='self', sh=None, dd=''), 'Wish': dict(m='self', dd=''), 'Teleport': dict(m='self', dd=''), 'Time Stop': dict(m='self', dd=''),
 'Reincarnate': dict(m='self', dd=''), 'Control Weather': dict(m='self', dd=''), 'Forbiddance': dict(m='self', dd=''), 'Meld into Stone': dict(m='self', dd=''), 'Dimension Door': dict(m='self', dd=''),
 'Power Word Kill': dict(m='auto'), 'Mass Healing Word': dict(k=6), 'Mass Cure Wounds': dict(k=6), 'Prayer of Healing': dict(k=5), 'Shield': dict(m='fx'), 'Spirit Guardians': dict(m='fx')}
SELF = dict(m='self', sh=None, z=0, sv='', dd='', hf=0)  # plays as a shimmer around the caster: what it does is up to the table
for n in '''Alter Self|Divine Favor|Divine Smite|Fire Shield|Shillelagh|Shining Smite|False Life|Contact Other Plane|Detect Thoughts|Dispel Evil and Good|Magic Jar|Scrying|Antipathy/Sympathy|Dream|Guardian of Faith|Faithful Hound|Prismatic Wall|Wall of Stone|Storm of Vengeance|Planar Binding|Conjure Animals|Conjure Elemental|Tsunami|Control Water|Alarm|Creation|Fabricate|Guards and Wards|Magnificent Mansion|Create or Destroy Water|Purify Food and Drink|Seeming|Ensnaring Strike|Searing Smite|Imprisonment|Find Traps'''.split('|'): FIX[n] = dict(SELF)
FX = dict(m='fx', sh=None, z=0, sv='', dd='', hf=0)  # a glow on whoever it's cast on
for n in '''Hex|Hunter's Mark|Conjure Minor Elementals|Holy Aura|Sanctuary|Dragon's Breath|Blur|Mirror Image|Expeditious Retreat|See Invisibility|Pass without Trace|Foresight|Etherealness'''.split('|'): FIX[n] = dict(FX)
FIX.update({'Spike Growth': dict(m='area', sh='burst', z=20, dd=''), 'Heat Metal': dict(m='auto', sv=''), 'Gust of Wind': dict(sh='line', z=60), 'Flaming Sphere': dict(sh='burst', z=5), 'Fire Storm': dict(sh='burst', z=15), 'Earthquake': dict(sh='burst', z=100, dd='', hf=0),
 'Wall of Ice': dict(sh='burst', z=10), 'Wall of Thorns': dict(sh='burst', z=10), 'Wind Wall': dict(sh='burst', z=10), 'Blade Barrier': dict(sh='burst', z=10), 'Phantasmal Force': dict(sh=None, z=0), 'Prismatic Spray': dict(dd=''),
 'Eyebite': dict(r=60), 'Bane': dict(dd='', k=3), 'Mass Suggestion': dict(k=12), 'Divine Word': dict(k=12), 'Compulsion': dict(k=12), 'Animal Shapes': dict(k=12), 'Water Walk': dict(k=10),
 'Heal': dict(m='heal', dd='70', up={7: '80', 8: '90', 9: '100'}), 'Mass Heal': dict(m='heal', dd='700', k=1), 'Power Word Heal': dict(m='heal', dd='999')})
for n in ('Geas', 'Bestow Curse', 'Confusion', 'Ray of Enfeeblement', 'Web', 'Ensnaring Strike'): FIX.setdefault(n, {})['dd'] = ''
# Spells the SRD leaves out that people at the table use: just the numbers, described in our own words.
EXTRA = [
 dict(n='Witch Bolt', l=1, s='evocation', t='action', rt='60 feet', r=60, m='atk', dd='2d12', dt=['lightning'], du='1 minute', rd=10, cc=1, up={L: f'{L+1}d12' for L in range(2, 10)}, c=['sorcerer', 'warlock', 'wizard'], cp='VSM', d='A beam of lightning locks onto one creature. On later turns you can keep it running as a bonus action for 1d12 more damage.'),
 dict(n='Melf’s Minute Meteors', l=3, s='evocation', t='action', rt='Self, thrown 120 feet', r=120, m='save', sh='burst', z=5, sv='dex', hf=1, dd='2d6', dt=['fire'], du='10 minutes', rd=100, cc=1, ch=6, c=['sorcerer', 'wizard'], cp='VSM', d='Six small meteors circle you. Throw one or two at a time; each bursts where it lands.', h='Two more meteors for each slot level above 3.'),
 dict(n='Mind Sliver', l=0, s='enchantment', t='action', rt='60 feet', r=60, m='save', sv='int', dd='1d6', dt=['psychic'], pl={5: '2d6', 11: '3d6', 17: '4d6'}, c=['sorcerer', 'warlock', 'wizard'], cp='V', d='A spike of psychic energy. If it fails, the target also subtracts 1d4 from its next saving throw before the end of your next turn.'),
 dict(n='Thunderclap', l=0, s='evocation', t='action', rt='Self (5 feet)', r=0, m='save', sh='self', z=5, sv='con', dd='1d6', dt=['thunder'], pl={5: '2d6', 11: '3d6', 17: '4d6'}, c=['bard', 'druid', 'sorcerer', 'warlock', 'wizard'], cp='S', d='A clap of thunder hits everyone right next to you. It can be heard 100 feet away.'),
 dict(n='Sword Burst', l=0, s='conjuration', t='action', rt='Self (5 feet)', r=0, m='save', sh='self', z=5, sv='dex', dd='1d6', dt=['force'], pl={5: '2d6', 11: '3d6', 17: '4d6'}, c=['sorcerer', 'warlock', 'wizard'], cp='V', d='A ring of spectral blades sweeps everyone right next to you.'),
 dict(n='Word of Radiance', l=0, s='evocation', t='action', rt='Self (5 feet)', r=0, m='save', sh='self', z=5, sv='con', dd='1d6', dt=['radiant'], pl={5: '2d6', 11: '3d6', 17: '4d6'}, c=['cleric'], cp='VM', d='Burning light hits the creatures you choose right next to you.'),
 dict(n='Toll the Dead', l=0, s='necromancy', t='action', rt='60 feet', r=60, m='save', sv='wis', dd='1d8', dt=['necrotic'], pl={5: '2d8', 11: '3d8', 17: '4d8'}, c=['cleric', 'warlock', 'wizard'], cp='VS', d='A mournful bell rings for one creature. Use d12s instead of d8s if it’s already hurt.'),
 dict(n='Thunder Step', l=3, s='conjuration', t='action', rt='90 feet (the blast is around where you left)', r=0, m='save', sh='self', z=10, sv='con', hf=1, dd='3d10', dt=['thunder'], up={L: f'{L}d10' for L in range(4, 10)}, c=['sorcerer', 'warlock', 'wizard'], cp='V', d='You teleport to a space you can see, up to 90 feet away, and thunder booms where you were. You can bring one willing creature that’s next to you.'),
 dict(n='Aganazzar’s Scorcher', l=2, s='evocation', t='action', rt='Self (30-foot line)', r=0, m='save', sh='line', z=30, sv='dex', hf=1, dd='3d8', dt=['fire'], up={L: f'{L+1}d8' for L in range(3, 10)}, c=['sorcerer', 'wizard'], cp='VSM', d='A line of roaring flame shoots out from you.'),
 dict(n='Erupting Earth', l=3, s='transmutation', t='action', rt='120 feet', r=120, m='save', sh='burst', z=10, sv='dex', hf=1, dd='3d12', dt=['bludgeoning'], up={L: f'{L}d12' for L in range(4, 10)}, c=['druid', 'sorcerer', 'wizard'], cp='VSM', d='The ground bursts up in a 20-foot cube and leaves it hard to walk through.'),
 dict(n='Hunger of Hadar', l=3, s='conjuration', t='action', rt='150 feet', r=150, m='area', sh='burst', z=20, du='1 minute', rd=10, cc=1, lv='smoke', dt=['cold'], c=['warlock'], cp='VSM', d='A sphere of blackness and cold. Creatures inside can’t see, take 2d6 cold if they start their turn there, and 2d6 acid if they end it there and fail a Dexterity save.'),
 dict(n='Synaptic Static', l=5, s='enchantment', t='action', rt='120 feet', r=120, m='save', sh='burst', z=20, sv='int', hf=1, dd='8d6', dt=['psychic'], c=['bard', 'sorcerer', 'warlock', 'wizard'], cp='VS', d='Psychic energy explodes at a point. Those who fail have muddled thoughts for a minute: they subtract 1d6 from attack rolls, ability checks and concentration saves.'),
 dict(n='Hound of Ill Omen', l=0, s='conjuration', t='bonus action', rt='120 feet', r=120, m='self', pt=3, hide=1, c=[], d='')]
EXTRA = [e for e in EXTRA if not e.get('hide')]
def plain(x): return re.sub(r'\*\*|(?<!\w)_(?=\S)|(?<=\S)_(?!\w)', '', x or '').strip()  # no markdown marks
def dice(x): return re.sub(r'\s+', '', x or '')
res = []
for x in S:
    f = x['fields']; d = f['desc']; o = {'n': f['name'], 'l': f['level'], 's': f['school'], 't': f['casting_time'].replace('-', ' '), 'rt': f['range_text']}
    rt = f['range_text'].lower(); o['r'] = 5 if rt.startswith('touch') else 0 if rt.startswith('self') else (f['range'] if f['range_unit'] == 'feet' and f['range'] else None)
    if o['r'] and o['r'] > 6000: o['r'] = None
    atk = bool(re.search(r'spell attack', d)); sv = AB.get(f['saving_throw_ability'], ''); dd = dice(f['damage_roll'])
    heal = bool(re.search(r'regains?[^.]*Hit Points', d)) and not f['damage_types'] and bool(dd)
    sh = z = None
    m = re.search(r'(\d+)[- ]foot[- ]long,? (?:and )?(\d+)[- ]foot[- ]wide Line|(\d+)[- ]foot[- ]wide,? (\d+)[- ]foot[- ]long Line', d)
    if m: sh, z = 'line', int(m[1] or m[4])
    if not sh:
        m = re.search(r'(\d+)[- ]foot[- ]radius[^.]{0,30}?(Sphere|Cylinder)|(\d+)[- ]foot[- ]tall, (\d+)[- ]foot[- ]radius Cylinder', d)
        if m: sh, z = 'burst', int(m[4] or m[1])
    if not sh:
        m = re.search(r'(\d+)[- ]foot[- ](Cone|Cube|Emanation)', d)
        if m: z = int(m[1]); sh = {'Cone': 'cone', 'Emanation': 'self', 'Cube': 'burst'}[m[2]]
        if m and m[2] == 'Cube':
            if o['r'] == 0: sh = 'self'
            else: z = max(5, 5 * round(z / 10))
    if not sh:
        m = re.search(r'(\d+)[- ]foot square', d)
        if m and o['r']: sh, z = 'burst', max(5, 5 * round(int(m[1]) / 10))
    if sh == 'burst' and o['r'] == 0: sh = 'self'
    k = f['target_count'] or 1
    m = re.search(r'up to (\w+) (?:\w+ )?creatures', d)
    if m and m[1].lower() in WORD and not sh: k = max(k, WORD[m[1].lower()])
    lasting = f['duration'] not in ('instantaneous',) and not f['duration'].startswith('special')
    if atk: mode = 'atk'; sh = None if o['r'] != 0 else sh
    elif heal: mode = 'heal'; sh = None
    elif sv and (dd or re.search(r'saving throw|save', d)): mode = 'save'
    elif f['damage_types'] and dd: mode = 'auto'; sh = None
    elif sh and sh != 'self': mode = 'area'
    elif lasting and re.search(r'[Yy]ou touch a|creature you touch|willing creature|creatures? (?:of your choice )?(?:that you can see )?within range|bless|on yourself|protects you|surrounds you|you gain|around you|You (?:are|become)|your (?:Speed|appearance)', d) and f['casting_time'] in ('action', 'bonus-action', 'reaction'): mode = 'fx'
    else: mode = 'self'
    up, uk, pl, pk = {}, {}, {}, {}
    for c in O:
        c = c['fields']
        if c['parent'] != x['pk']: continue
        t, L = c['type'].rsplit('_', 1); a, b = (up, uk) if t == 'slot_level' else (pl, pk)
        if c['damage_roll']: a[int(L)] = dice(c['damage_roll'])
        if c['target_count']: b[int(L)] = c['target_count']
    # "up to three creatures … one more per slot level": the source counts from one
    if uk and k > 1 and min(uk) == f['level'] + 1 and uk[min(uk)] != k + 1: uk = {L: k + L - f['level'] for L in uk}
    m = re.search(r'\d+d\d+ \w+ damage and (\d+d\d+) (\w+) damage', d)
    if m and dd and '+' not in dd:
        dd += '+' + m[1]; up = {L: v + '+' + m[1] for L, v in up.items()}
    rounds = {'1 round': 1, '1 minute': 10, '10 minutes': 100, '1 hour': 600}.get(f['duration'], 0)
    o.update(m=mode, sh=sh, z=z or 0, sv=sv if mode == 'save' else '', hf=1 if mode == 'save' and re.search(r'half (?:as much|the|damage)', d) else 0, dd=dd if mode in ('atk', 'save', 'auto', 'heal') else '', dt=f['damage_types'], k=k, up=up, uk=uk, pl=pl, pk=pk,
             du=f['duration'], rd=rounds, cc=1 if f['concentration'] else 0, lv=LEAVE.get(f['name']), c=[c.split('_')[1] for c in f['classes']],
             cp=''.join(a for a, b in (('V', f['verbal']), ('S', f['somatic']), ('M', f['material'])) if b), mt=f['material_specified'] if f['material_cost'] else None, d=plain(d), h=plain(f['higher_level']))
    if mode == 'save' and not dd: o['dt'] = []
    o.update(FIX.get(f['name'], {}))
    if o['m'] in ('self', 'fx'): o['dd'] = ''; o['sv'] = ''; o['hf'] = 0; o['sh'] = None if o['m'] == 'self' else o['sh']
    if o.get('uk') and o['k'] > 1 and o['uk'].get(o['l'] + 1, o['k'] + 1) != o['k'] + 1: o['uk'] = {L: o['k'] + L - o['l'] for L in o['uk']}
    res.append({a: b for a, b in o.items() if b not in (None, '', [], {}, 0) or a in ('l', 'r')})
for e in EXTRA: res.append({'x': 1, **e})
res.sort(key=lambda o: o['n'])
json.dump({'credit': 'This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.', 'spells': res}, open(out, 'w'), ensure_ascii=False, separators=(',', ':'))
print(len(res), 'spells')
