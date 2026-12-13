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
function setup(overrides={}) {
 const {react,mount}=miniReact();const calls=[];
 const Modal=loadTs('src/features/squat/SquatCalibrationModal.tsx',{mocks:{
  react,'react-native':{Modal:'Modal',View:'View',Text:'Text',ScrollView:'ScrollView',StyleSheet:{create:x=>x}},
  '@expo/vector-icons':{Ionicons:'Icon'},'react-native-reanimated':{useReducedMotion:()=>true},
  '../../components/ui/PressFeedback':{default:'Button'},
  '../../components/desk/DeskPostureFigure':{UPRIGHT:{}},'./SquatFigure':{default:'Figure'},
 }}).default;
 const props={visible:true,onClose:()=>calls.push('close'),steps:Array.from({length:7},(_,i)=>({title:`position ${i+1}`,instruction:'hold a comfortable squat',hint:'rest between steps',seconds:3,pose:{},squatAmount:0.75})),
  selected:1,onSelect:i=>calls.push(['select',i]),results:Array(7).fill(null),onCapture:()=>calls.push('capture'),onRestart:()=>calls.push('restart'),capturing:false,countdown:3,canCapture:true,warning:null,error:null,liveRows:[{label:'back angle',value:'14.2°'}],liveHint:'from squat reference',complete:false,...overrides};
 const mounted=mount(()=>Modal(props));let tree=mounted.render();tree=mounted.render();
 return {calls,tree,props,render:()=>mounted.render()};
}
test('guided calibration is a dismissible modal with live angles and selectable numbered steps',()=>{
 const s=setup();assert.equal(s.tree.type,'Modal');assert.equal(s.tree.props.visible,true);
 assert.match(text(s.tree),/14.2°/);assert.match(text(s.tree),/step 2 of 7/);
 const tabs=nodes(s.tree).filter(n=>n.props?.accessibilityRole==='tab');assert.equal(tabs.length,7);
 tabs[4].props.onPress();assert.deepEqual(s.calls,[['select',4]]);
 s.tree.props.onRequestClose();assert.equal(s.calls.at(-1),'close');
});
test('completed modal shows saved degrees and dates and permits reviewing a numbered step',()=>{
 const capturedAt='2026-12-13T01:00:00Z';
 const s=setup({complete:true,results:Array(7).fill({capturedAt,rows:[{label:'saved angle',value:'32.5°'}]})});
 assert.match(text(s.tree),/calibration complete/);assert.match(text(s.tree),/32.5°/);
 assert.ok(text(s.tree).includes(new Date(capturedAt).toLocaleString()));
 nodes(s.tree).find(n=>n.props?.accessibilityRole==='tab').props.onPress();
 assert.match(text(s.render()),/reading saved/);
});
test('capture locks step navigation and displays countdown',()=>{
 const s=setup({capturing:true,countdown:2});
 const tab=nodes(s.tree).find(n=>n.props?.accessibilityRole==='tab');assert.equal(tab.props.disabled,true);
 tab.props.onPress();assert.deepEqual(s.calls,[]);assert.match(text(s.tree),/capturing live angles/);
});
