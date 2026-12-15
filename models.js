const m=require('mongoose'); const S=m.Schema; const ref=(name)=>({type:S.Types.ObjectId,ref:name,required:true});
const User=m.model('User',new S({username:{type:String,unique:true,required:true},password:{type:String,required:true,select:false},name:{type:String,required:true},phone:String}));
const Group=m.model('Group',new S({group_name:{type:String,required:true},start_date:{type:Date,required:true},end_date:{type:Date,required:true},creator_id:ref('User'),products:[{product_name:{type:String,required:true},price:{type:Number,min:0,required:true}}]}, {timestamps:true}));
const order=new S({user_id:ref('User'),group_buying_id:ref('Group'),items:[{product_id:S.Types.ObjectId,product_name:String,price:Number,quantity:{type:Number,min:1}}],total_amount:Number},{timestamps:true});order.index({user_id:1,group_buying_id:1},{unique:true});
module.exports={User,Group,Order:m.model('Order',order)};
