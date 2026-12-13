import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, miniReact } from './helpers/harness.mjs';
function nodes(tree) {
 if(Array.isArray(tree))return tree.flatMap(nodes);
 if(!tree||typeof tree!=='object')return [];
 return [tree,...nodes(tree.props?.children)];
}
function text(tree) {
 if(Array.isArray(tree))return tree.map(text).join('');
 if(tree===null||tree===undefined||typeof tree==='boolean')return '';
 return typeof tree==='object'?text(tree.props?.children):String(tree);
}
test('visual summary includes every rep and updates the selected form and duration',()=>{
 const {react,mount}=miniReact();
 const Summary=loadTs('src/features/squat/SquatSessionSummary.tsx',{mocks:{
  react,'react-native':{View:'View',Text:'Text',ScrollView:'ScrollView',StyleSheet:{create:x=>x}},
  '@expo/vector-icons':{Ionicons:'Icon'},'../../components/ui/PressFeedback':{default:'Button'},
 }}).default;
 const cycles=Array.from({length:12},(_,i)=>({number:i+1,durationMs:i===11?4000:2000,form:i===11?'tilted_left':'upright'}));
 const view=mount(()=>Summary({cycles}));let tree=view.render();
 assert.match(text(tree),/12 squats · 2.2 s average/);
 const toggle=nodes(tree).find(n=>n.props?.accessibilityLabel==='last session summary');
 assert.equal(toggle.props.accessibilityState.expanded,false);
 assert.equal(nodes(tree).filter(n=>n.props?.accessibilityRole==='button').length,1);
 toggle.props.onPress();tree=view.render();
 const buttons=nodes(tree).filter(n=>n.props?.accessibilityRole==='button' && n.props?.accessibilityState?.selected!==undefined);
 assert.equal(buttons.length,12);
 assert.equal(buttons[0].props.accessibilityState.selected,true);
 buttons[11].props.onPress();tree=view.render();
 assert.match(text(tree),/squat 12 · 4.0 s/);
 assert.match(text(tree),/back form · shifting left/);
 assert.equal(nodes(tree).filter(n=>n.props?.accessibilityState?.selected!==undefined)[11].props.accessibilityState.selected,true);
});
