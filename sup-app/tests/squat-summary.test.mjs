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
function setup(cycles) {
 const {react,mount}=miniReact();
 const Summary=loadTs('src/features/squat/SquatSessionSummary.tsx',{mocks:{
  react,'react-native':{View:'View',Text:'Text',StyleSheet:{create:x=>x}},
  '@expo/vector-icons':{Ionicons:'Icon'},'../../components/ui/PressFeedback':{default:'Button'},
 }}).default;
 return mount(()=>Summary({cycles}));
}
test('compact summary shows rep-based form percentages instead of individual reps',()=>{
 const cycles=Array.from({length:12},(_,i)=>({number:i+1,durationMs:i===11?40000:2000,form:i===11?'tilted_left':'upright'}));
 const view=setup(cycles);let tree=view.render();
 assert.match(text(tree),/12 squats · 92% good alignment/);
 const toggle=nodes(tree).find(n=>n.props?.accessibilityLabel==='last session summary');
 assert.equal(toggle.props.accessibilityState.expanded,false);
 toggle.props.onPress();tree=view.render();
 assert.match(text(tree),/back form · % of squats/);
 assert.match(text(tree),/shifting left8%/);
 assert.equal(nodes(tree).filter(n=>n.props?.accessibilityRole==='button').length,1);
 assert.doesNotMatch(text(tree),/squat 12/);
});
test('rounded form percentages total 100 and empty sessions render nothing',()=>{
 const view=setup(['upright','slouched','tilted_left'].map((form,i)=>({form,number:i+1,durationMs:2000})));
 let tree=view.render();nodes(tree).find(n=>n.props?.accessibilityRole==='button').props.onPress();tree=view.render();
 const labels=nodes(tree).filter(n=>n.props?.accessible).map(n=>n.props.accessibilityLabel);
 assert.equal(labels.reduce((sum,label)=>sum+Number(label.match(/(\d+)%/)[1]),0),100);
 assert.equal(setup([]).render(),null);
});
