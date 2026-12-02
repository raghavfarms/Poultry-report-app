import mongoose from 'mongoose';

const shedSchema=new mongoose.Schema({

   code:{
    type:String,
    required:[true,'Shed code is Required '],
    trim:true,
    uppercase:true,
    maxlength:30,

   },

   name:{
    type:String,
    required:[true,'Shed name is Required '],
    trim:true,
    maxlength:120
   },

    farm:{
     type:mongoose.Schema.Types.ObjectId,
     ref:'Firm',
     required:[true,'Farm is Required ']
    },

    shedType:{
        type:String,
        required:[true,'Shed type is Required '],
        enum: ['Brooder', 'Grower', 'Pre-Breeder', 'Layer / Breeder', 'Other'],
      default: 'Layer / Breeder',
    },
    
    capacity:{
        type:Number,
        required:[true,'Shed capacity is Required '],
        min:0,
        default:0,
    },
    active:{
        type:Boolean,
        default:true,
        index:true,
    },
    createdBy:{
        type:mongoose.Schema.Types.ObjectId,
        ref:'User',
        required:true,
    }

},{timestamps:true})

shedSchema.index({farm:1,code:1},{unique:true})

export default  mongoose.model('Shed',shedSchema)